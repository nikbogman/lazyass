// Running agents: their files, their permissions and what they hand back.
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { adapter, type Level, type Mcp, type Permissions } from "./adapter.ts";
import { denyRules, forbidden } from "./git.ts";
import { block, stuck } from "./handover.ts";
import type { Invalid } from "./parse.ts";
import { log, save, type State, step, worktreeDir } from "./state.ts";
import { waitForLimit } from "./steer.ts";

/** `factory/`: the code, `agents/` and `recipes/`. `skills/` is next to it, in the repo. */
export const ROOT = dirname(import.meta.dir);
export const REPO = dirname(ROOT);

/** A Markdown file with `key: value` frontmatter. */
export function markdown(path: string): { meta: Record<string, string>; body: string } {
  const text = readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");
  const [, head, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text)!;
  return { meta: Object.fromEntries(head!.split("\n").map((l) => l.split(/:\s*/))), body: body!.trim() };
}

/** A file of the feature state in the worktree. */
export const stateFile = (s: State, file: string) => join(worktreeDir(s.name), ".lazyass", file);

export const read = (s: State, file: string) => {
  const path = stateFile(s, file);
  return existsSync(path) ? readFileSync(path, "utf8") : "";
};

export const offLimits = (s: Pick<State, "config">) => ["lazyass.toml", ...s.config.offLimits, ...s.config.copy];
export const secretRules = (s: Pick<State, "config">) => denyRules(offLimits(s));
export const NEVER = ["Bash(git push:*)"];

// Tested against the real CLI, 2026-12-27. `Read(./**)` also covers Glob and Grep; allowing those by
// name lets them search outside the worktree. `git commit` must start with -m, because
// `git commit -F ../.env` would put a secret in a commit message. `git diff` takes no paths for the same reason.
const BUILDER_GIT = [
  "git status:*",
  "git log:*",
  "git diff",
  "git diff HEAD",
  "git diff --cached",
  "git add:*",
  "git commit -m:*",
];

/** For agents that read the project and write one file. */
export const writerOf = (s: State, file: string): Permissions => ({
  tools: ["Read", "Edit", "Write", "Glob", "Grep"],
  allow: ["Read(./**)", `Edit(./.lazyass/${file})`],
  deny: [...NEVER, ...secretRules(s)],
});

export const dispatcherPermissions = (s: State) => writerOf(s, "spec.md");
export const plannerPermissions = (s: State) => writerOf(s, "plan.md");
export const explorerPermissions = (s: State) => writerOf(s, "cause.md");

export function reviewerPermissions(s: State): Permissions {
  const p = writerOf(s, "findings.md");
  // It judges the code, not what the Builders said about it.
  return { ...p, deny: [...p.deny, "Read(./.lazyass/progress.md)"] };
}

export const builderPermissions = (s: State): Permissions => ({
  tools: ["Read", "Edit", "Write", "Glob", "Grep", "Bash"],
  allow: [
    "Read(./**)",
    "Edit(./**)",
    ...BUILDER_GIT.map((c) => `Bash(${c})`),
    ...s.config.check.map((c) => `Bash(${c})`),
  ],
  deny: [
    ...NEVER,
    // --output writes and --pathspec-from-file reads outside the worktree. git takes shortened option names too.
    "Bash(git *--ou*)",
    "Bash(git *--pa*)",
    "Edit(./.git)",
    "Edit(./.git/**)",
    ...[
      ".gitignore",
      "request.md",
      "spec.md",
      "plan.md",
      "findings.md",
      "diff.patch",
      "cause.md",
      "reply.md",
      "verified.md",
    ].map((f) => `Edit(./.lazyass/${f})`),
    ...secretRules(s),
  ],
});

type Agent = "dispatcher" | "planner" | "explorer" | "builder" | "reviewer" | "verifier";

export async function runAgent(
  s: State,
  agent: Agent,
  level: Level | undefined,
  prompt: string,
  permissions: Permissions,
  checklist?: string,
  mcp?: Mcp,
) {
  const { meta, body } = markdown(`agents/${agent}.md`);
  // The Reviewer's file ends with its checklists. It is shown only the one for this job.
  const [own, ...lists] = body.split(/^(?=## Checklist: )/m);
  const request = {
    agent,
    instructions: own + (checklist ? lists.find((l) => l.startsWith(`## Checklist: ${checklist}\n`))! : ""),
    prompt,
    cwd: worktreeDir(s.name),
    level: level ?? (meta.level as Level),
    effort: meta.effort!,
    permissions,
    mcp,
  };
  const run = await adapter();
  for (;;) {
    const began = Date.now();
    const r = await run(request);
    log(s.name, {
      agent,
      step: step(s),
      level: request.level,
      effort: request.effort,
      model: r.model,
      durationMs: Date.now() - began,
      ok: r.ok,
      usage: r.usage,
      costUsd: r.costUsd,
      denials: r.denials,
      ...(r.ok ? {} : { error: r.text }),
    });
    // A usage limit is no failed attempt: wait, then the same step again.
    if (r.ok || !r.resetsAt) return r;
    await waitForLimit(s, r.resetsAt);
  }
}

export const tail = (t: string, n = 6000) => (t.length > n ? "[...]\n" + t.slice(-n) : t);

export const describe = (bad: Map<string, string>) =>
  [...bad]
    .slice(0, 20)
    .map(([path, why]) => `${path} (${why})`)
    .join(", ");

/**
 * Runs an agent that hands back one file in `.lazyass/`, with one retry if the file is refused.
 * Returns nothing when the feature has ended.
 */
export async function produce<T extends object>(
  s: State,
  agent: Exclude<Agent, "builder">,
  file: "spec.md" | "plan.md" | "cause.md" | "findings.md" | "reply.md" | "verified.md",
  parse: (text: string) => Invalid | T,
  prompt: string,
  permissions: Permissions,
  /** `failed`: what to hand back instead of being stuck, when the agent fails or its file is refused twice. */
  { checklist, mcp, failed }: { checklist?: string; mcp?: Mcp; failed?: (why: string) => T } = {},
): Promise<T | undefined> {
  const who = agent[0]!.toUpperCase() + agent.slice(1);
  // A spec written just before the run was killed is kept. No Builder has run yet, so none can have planted it.
  let out = file === "spec.md" && existsSync(stateFile(s, file)) ? parse(read(s, file)) : undefined;
  while (!out || "error" in out) {
    rmSync(stateFile(s, file), { recursive: true, force: true });
    mkdirSync(dirname(stateFile(s, file)), { recursive: true });
    const again = s.rejected && `## Your last ${file} was rejected\n${s.rejected}`;
    const r = await runAgent(
      s,
      agent,
      undefined,
      [prompt, again].filter(Boolean).join("\n\n"),
      permissions,
      checklist,
      mcp,
    );
    const bad = await forbidden(s);
    if (bad.size) return void block(s, `The ${who} touched forbidden files: ${describe(bad)}. Nothing was pushed.`);
    if (!r.ok) {
      if (!failed) return void (await stuck(s, `The ${who} failed: ${tail(r.text, 1000)}`));
      out = failed(`the ${who} failed`); // its words are in the log only: they may hold anything
      break;
    }
    out = parse(read(s, file));
    if ("error" in out) {
      if (s.rejected && failed) {
        out = failed(`the ${who}'s report was rejected twice`);
        break;
      }
      if (s.rejected) return void (await stuck(s, `The ${who}'s ${file} was rejected twice. ${out.error}`));
      s.rejected = out.error;
      save(s);
    }
  }
  s.rejected = undefined;
  return out as T;
}
