// Running agents: their files, their permissions and what they hand back.
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { forbidden } from "../branch.ts";
import { isLevel, type Level, LEVELS } from "../config.ts";
import { hasScreenshots, ROOT, worktreeDir } from "../paths.ts";
import { denyRules, offLimits } from "../patterns.ts";
import { block, stuck, waitForLimit } from "../run/end.ts";
import { log, type State, update } from "../state.ts";
import { step } from "../step.ts";
import { adapter, type Mcp, type Permissions, type Response } from "./adapter.ts";
import {
  checkSpec,
  type Invalid,
  parseCause,
  parseFindings,
  parseRemovals,
  parseReply,
  parseRevisedPlan,
  parseVerified,
} from "./parse.ts";
import { blocks } from "./prompt.ts";

/** A Markdown file with `key: value` frontmatter. */
export function markdown(path: string): { meta: Record<string, string>; body: string } {
  const text = readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");
  const [, head, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text)!;
  const pair = (line: string): [string, string] => {
    const [key = "", value = ""] = line.split(/:\s*/);
    return [key, value];
  };
  return { meta: Object.fromEntries(head!.split("\n").map(pair)), body: body!.trim() };
}

/** A file of the feature state in the worktree. */
export const stateFile = (s: State, file: string) => join(worktreeDir(s.name), ".lazyass", file);

export const read = (s: State, file: string) => {
  const path = stateFile(s, file);
  return existsSync(path) ? readFileSync(path, "utf8") : "";
};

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

type Name = "dispatcher" | "planner" | "explorer" | "builder" | "reviewer" | "verifier";

/** An agent that reads the project and hands back one file in `.lazyass/`. */
type Agent<T extends object> = {
  name: Exclude<Name, "builder">;
  file: string;
  /** The section of the agent's file for this job, such as "Job: cause". */
  part?: string;
  parse: (text: string, s: State) => Invalid | T;
  /** Denied on top of what no agent may do. */
  deny?: string[];
  /** What to go on with, instead of being stuck, when the agent fails or its file is refused twice. */
  failed?: (why: string) => T;
};

/** The recipe a spec must use, if that is settled. A spec the Planner sent back stays a feature. */
export const chosenRecipe = (s: State) => (s.specProblem ? "feature" : s.forced);
/**
 * The same for a changed spec. Once a bug's cause is known, or a cleanup's list is made, there may be commits, which
 * only a plan can take in a new direction.
 */
export const changedRecipe = (s: State) => (s.recipe === "feature" || s.cause || s.removals ? "feature" : s.forced);

// Those that judge the work don't see what the Builders said about it.
const NO_PROGRESS = ["Read(./.lazyass/progress.md)"];

export const AGENTS = {
  dispatcher: { name: "dispatcher", file: "spec.md", parse: (text, s) => checkSpec(text, s.request, chosenRecipe(s)) },
  /** The Dispatcher again, for a message from the user. */
  dispatcherReply: {
    name: "dispatcher",
    file: "reply.md",
    parse: (text, s) => parseReply(text, s.request, changedRecipe(s)),
  },
  planner: { name: "planner", file: "plan.md", parse: (text, s) => parseRevisedPlan(s, text) },
  explorer: {
    name: "explorer",
    file: "cause.md",
    part: "Job: cause",
    parse: (text, s) => parseCause(text, !!s.config.verify),
  },
  /** The Explorer again, for a cleanup. */
  explorerCleanup: {
    name: "explorer",
    file: "removals.md",
    part: "Job: cleanup",
    parse: (text) => parseRemovals(text),
  },
  reviewer: { name: "reviewer", file: "findings.md", parse: (text) => parseFindings(text), deny: NO_PROGRESS },
  verifier: {
    name: "verifier",
    file: "verified.md",
    parse: (text, s) => {
      const out = parseVerified(text);
      if ("error" in out || "notChecked" in out || out.findings.length || hasScreenshots(s.name)) return out;
      return { error: "Take at least one screenshot of the result." };
    },
    deny: NO_PROGRESS,
    failed: (why) => ({ notChecked: why }), // not the change's fault
  },
} satisfies Record<string, Agent<object>>;

/** What a Builder must not change in `.lazyass/`: what the other agents hand back, and the script's own files. */
const NOT_THE_BUILDERS = [...Object.values(AGENTS).map((a) => a.file), ".gitignore", "request.md", "diff.patch"];

/**
 * The quick check takes paths the Builder chooses, so its arguments are refused for off-limits and copied files and
 * for paths outside the worktree. In these rules `*` matches any text, spaces and "/" included, and deny wins over
 * allow. They only see the command's text: a folder that holds such a file gets through.
 */
function quickCheckDenies(s: State): string[] {
  const command = s.config.quickCheck;
  if (!command) return [];
  // One short rule per pattern, because the Windows command line has a length limit. It refuses a bit too much, such
  // as `src/backups.ts` for `backups/**`, to err on the safe side. A "\" in place of a "/" is caught too.
  const files = offLimits(s).map((p) => {
    const text = p.replace(/(?:\[[^\]]*\]|[*?/()])+/g, "*").replace(/^\*|\*$/g, "");
    return text ? `*${text}*` : "*";
  });
  // Up and out, home and variables, and absolute paths, the last two for `C:/x` and `C:\x`. None may end in ":*",
  // which would make the rule a prefix.
  const outside = ["*..*", "*~*", "*$*", "/*", "* /*", '*"/*', "*'/*", "*=/*", "*:/*", "*:**"];
  return [...files, ...outside].map((args) => `Bash(${command} ${args})`);
}

export const builderPermissions = (s: State): Permissions => ({
  tools: ["Read", "Edit", "Write", "Glob", "Grep", "Bash"],
  allow: [
    "Read(./**)",
    "Edit(./**)",
    ...BUILDER_GIT.map((c) => `Bash(${c})`),
    ...s.config.check.map((c) => `Bash(${c})`),
    ...(s.config.quickCheck ? [`Bash(${s.config.quickCheck}:*)`] : []),
  ],
  deny: [
    ...NEVER,
    // --output writes and --pathspec-from-file reads outside the worktree. git takes shortened option names too.
    "Bash(git *--ou*)",
    "Bash(git *--pa*)",
    "Edit(./.git)",
    "Edit(./.git/**)",
    ...NOT_THE_BUILDERS.map((f) => `Edit(./.lazyass/${f})`),
    ...secretRules(s),
    ...quickCheckDenies(s),
  ],
});

type Job = {
  prompt: string;
  cwd: string;
  permissions: Permissions;
  /** What this job needs, instead of the level in the agent's file. */
  level?: Level;
  /** The chosen level. The agent runs at this or what the job needs, whichever is higher. */
  min?: Level;
  /** The section of the agent's file this job is shown, such as "Checklist: spec". */
  part?: string;
  mcp?: Mcp;
};

/** Runs an agent, and writes each call down. A usage limit is no failed attempt: wait, then the same call again. */
export async function callAgent(
  agent: Name | "mapper",
  { level, min, part, ...job }: Job,
  record: (call: object) => void,
  wait: (until: number) => Promise<void>,
): Promise<Response> {
  const { meta, body } = markdown(`agents/${agent}.md`);
  if (!isLevel(meta.level) || !meta.effort) throw new Error(`agents/${agent}.md needs a level and an effort.`);
  // A file may end with sections for single jobs, such as the Reviewer's checklists. Only the one for this job is shown.
  const [own, ...parts] = body.split(/^(?=## (?:Checklist|Job): )/m);
  const needed = level ?? meta.level;
  const request = {
    ...job,
    agent,
    instructions: own + (part ? parts.find((p) => p.startsWith(`## ${part}\n`))! : ""),
    level: min && LEVELS.indexOf(min) > LEVELS.indexOf(needed) ? min : needed,
    effort: meta.effort,
  };
  const run = await adapter();
  for (;;) {
    const began = Date.now();
    const r = await run(request);
    record({
      agent,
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
    if (r.ok || !r.resetsAt) return r;
    await wait(r.resetsAt);
  }
}

/** An agent of a feature, in its worktree. */
export const runAgent = (s: State, agent: Name, job: Omit<Job, "cwd" | "min">) =>
  callAgent(
    agent,
    { ...job, cwd: worktreeDir(s.name), min: s.config.level },
    (call) => log(s.name, { step: step(s), ...call }),
    (until) => waitForLimit(s, until),
  );

export const tail = (t: string, n = 6000) => (t.length > n ? "[...]\n" + t.slice(-n) : t);

export const describe = (bad: Map<string, string>) =>
  [...bad]
    .slice(0, 20)
    .map(([path, why]) => `${path} (${why})`)
    .join(", ");

/** Runs an agent for its file, with one retry if the file is refused. */
export async function produce<T extends object>(
  s: State,
  { name, file, part, parse, deny = [], failed }: Agent<T>,
  prompt: string,
  more: Pick<Job, "part" | "mcp"> = {},
): Promise<T> {
  const who = name[0]!.toUpperCase() + name.slice(1);
  const permissions = {
    tools: ["Read", "Edit", "Write", "Glob", "Grep"],
    allow: ["Read(./**)", `Edit(./.lazyass/${file})`],
    deny: [...NEVER, ...secretRules(s), ...deny],
  };
  // A spec written just before the run was killed is kept. A Builder can't have planted it: it may not edit
  // spec.md, and `plan` deletes it before the Dispatcher has to write it again.
  let out = file === "spec.md" && existsSync(stateFile(s, file)) ? parse(read(s, file), s) : undefined;
  while (!out || "error" in out) {
    rmSync(stateFile(s, file), { recursive: true, force: true });
    mkdirSync(dirname(stateFile(s, file)), { recursive: true });
    const again = s.rejected && `## Your last ${file} was rejected\n${s.rejected}`;
    const r = await runAgent(s, name, { prompt: blocks(prompt, again), permissions, part, ...more });
    const bad = await forbidden(s);
    if (bad.size) block(s, `The ${who} touched forbidden files: ${describe(bad)}. Nothing was pushed.`);
    if (!r.ok) {
      if (!failed) return stuck(s, `The ${who} failed: ${tail(r.text, 1000)}`);
      out = failed(`the ${who} failed`); // its words are in the log only: they may hold anything
      break;
    }
    out = parse(read(s, file), s);
    if ("error" in out) {
      if (s.rejected && failed) {
        out = failed(`the ${who}'s report was rejected twice`);
        break;
      }
      if (s.rejected) return stuck(s, `The ${who}'s ${file} was rejected twice. ${out.error}`);
      update(s, { rejected: out.error });
    }
  }
  s.rejected = undefined;
  return out;
}
