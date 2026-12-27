// The quick recipe: Dispatcher, Builder, checks, pull request.
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { adapter, type Level, type Permissions } from "./adapter.ts";
import {
  branchOf, clearIndexLock, commitAll, denyRules, discardNoise, forbidden, git, hasChanges, untracked,
} from "./git.ts";
import { exec, featureDir, load, lock, log, save, type State, worktreeDir } from "./state.ts";

export const ROOT = dirname(import.meta.dir);
const CHECK_TIMEOUT = 15 * 60_000;

/** A Markdown file with `key: value` frontmatter. */
function markdown(path: string): { meta: Record<string, string>; body: string } {
  const text = readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");
  const [, head, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text)!;
  return { meta: Object.fromEntries(head!.split("\n").map((l) => l.split(/:\s*/))), body: body!.trim() };
}

const read = (s: State, file: string) => {
  const path = join(worktreeDir(s.name), ".lazyass", file);
  return existsSync(path) ? readFileSync(path, "utf8") : "";
};

type Verdict = { error: string } | { stop: string } | { sections: Record<string, string> };

export function checkSpec(spec: string, request: string): Verdict {
  const text = spec.replace(/\r\n/g, "\n");
  const start = /^## Request[ \t]*$/m.exec(text);
  // The last one: the user's words may contain headings of their own.
  const recipe = [...text.matchAll(/^## Recipe[ \t]*$/gm)].at(-1);
  if (!start || !recipe || recipe.index < start.index) return { error: "It needs the headings ## Request and ## Recipe." };
  const squash = (t: string) => t.replace(/\r/g, "").replace(/^[ \t]*>[ \t]?/gm, "").replace(/\s+/g, " ").trim();
  if (!squash(text.slice(start.index, recipe.index)).includes(squash(request)))
    return { error: "## Request must contain the original words exactly." };
  const sections: Record<string, string> = {};
  for (const part of text.slice(recipe.index).split(/^## /m).slice(1)) {
    const [title, ...body] = part.split("\n");
    sections[title!.trim()] = body.join("\n").trim();
  }
  const verdict = sections["Recipe"] ?? "";
  if (/^(question|too big):\s*\S/i.test(verdict)) return { stop: verdict };
  if (!/^quick\b/i.test(verdict)) return { error: '## Recipe must start with "quick", "question:" or "too big:".' };
  for (const name of ["Goal", "Out of scope", "Assumptions", "Done when"])
    if (!sections[name]) return { error: `Section ## ${name} is missing or empty.` };
  if (!/^\s*- \[[ x]\] \S/m.test(sections["Done when"]!)) return { error: '## Done when must be a checklist ("- [ ] ...").' };
  return { sections };
}

async function runAgent(s: State, agent: "dispatcher" | "builder", level: Level | undefined, prompt: string, permissions: Permissions) {
  const { meta, body } = markdown(`agents/${agent}.md`);
  const request = {
    agent,
    instructions: body,
    prompt,
    cwd: worktreeDir(s.name),
    level: level ?? (meta.level as Level),
    effort: meta.effort!,
    permissions,
  };
  const run = await adapter();
  const began = Date.now();
  const r = await run(request);
  log(s.name, {
    agent, level: request.level, effort: request.effort, model: r.model, durationMs: Date.now() - began,
    ok: r.ok, usage: r.usage, costUsd: r.costUsd, denials: r.denials,
    ...(r.ok ? {} : { error: r.text }),
  });
  return r;
}

const secretRules = (s: State) => denyRules(["lazyass.json", ...s.config.offLimits, ...s.config.copy]);
const NEVER = ["Bash(git push:*)"];

// Tested against the real CLI, 2026-12-27. `Read(./**)` also covers Glob and Grep; allowing those by
// name lets them search outside the worktree. `git commit` must start with -m, because
// `git commit -F ../.env` would put a secret in a commit message. `git diff` takes no paths for the same reason.
const BUILDER_GIT = ["git status:*", "git log:*", "git diff", "git diff HEAD", "git diff --cached", "git add:*", "git commit -m:*"];

const dispatcherPermissions = (s: State): Permissions => ({
  tools: ["Read", "Edit", "Write", "Glob", "Grep"],
  allow: ["Read(./**)", "Edit(./.lazyass/spec.md)"],
  deny: [...NEVER, ...secretRules(s)],
});

const builderPermissions = (s: State): Permissions => ({
  tools: ["Read", "Edit", "Write", "Glob", "Grep", "Bash"],
  allow: [
    "Read(./**)", "Edit(./**)",
    ...BUILDER_GIT.map((c) => `Bash(${c})`),
    ...s.config.check.map((c) => `Bash(${c})`),
  ],
  deny: [
    ...NEVER,
    "Bash(git *--output*)", // writes outside the worktree
    "Edit(./.git)", "Edit(./.git/**)", "Edit(./.lazyass/.gitignore)", "Edit(./.lazyass/request.md)", "Edit(./.lazyass/spec.md)",
    ...secretRules(s),
  ],
});

function copyFiles(s: State) {
  const wt = worktreeDir(s.name);
  const tracked = new Set(Bun.spawnSync(["git", "ls-files", "-z"], { cwd: wt, windowsHide: true }).stdout.toString().split("\0"));
  const root = realpathSync(s.project);
  const copied = new Set(s.copied);
  for (const pattern of s.config.copy) {
    const found = [...new Bun.Glob(pattern).scanSync({ cwd: s.project, dot: true, onlyFiles: false })];
    for (const match of found) {
      const isDir = lstatSync(join(s.project, match)).isDirectory();
      const files = isDir ? [...new Bun.Glob("**").scanSync({ cwd: join(s.project, match), dot: true })].map((f) => join(match, f)) : [match];
      for (const file of files) {
        const path = file.split(sep).join("/");
        if (tracked.has(path)) continue; // the worktree has the committed version already
        const real = realpathSync(join(s.project, file));
        if (relative(root, real).startsWith("..")) throw new Error(`copy: ${path} points outside the project.`);
        mkdirSync(dirname(join(wt, file)), { recursive: true });
        cpSync(real, join(wt, file));
        copied.add(path);
      }
    }
  }
  s.copied = [...copied];
}

const tail = (t: string, n = 6000) => (t.length > n ? "[...]\n" + t.slice(-n) : t);

/** Returns what failed, or nothing. */
async function commands(s: State, list: string[]): Promise<string | undefined> {
  for (const command of list) {
    const r = await exec(command, { cwd: worktreeDir(s.name), timeoutMs: CHECK_TIMEOUT });
    log(s.name, { command, code: r.code });
    if (r.code !== 0) return `\`${command}\` exited with ${r.code}:\n${tail(`${r.out}\n${r.err}`.trim())}`;
  }
}

async function dispatch(s: State): Promise<boolean> {
  const recipe = markdown("recipes/quick.md").body;
  const specPath = join(worktreeDir(s.name), ".lazyass", "spec.md");
  let problem = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    // A spec that already passes (the run was interrupted) is kept.
    let verdict = checkSpec(read(s, "spec.md"), s.request);
    if ("error" in verdict) {
      const prompt = [
        `## Recipe\n${recipe}`,
        `## Request (the user's exact words)\n${s.request}`,
        s.context && `## Context from the chat (not the user's words)\n${s.context}`,
        `## Off limits\n${["lazyass.json", ...s.config.offLimits].join("\n")}`,
        problem && `## Your last spec was rejected\n${problem}`,
      ].filter(Boolean).join("\n\n");
      const r = await runAgent(s, "dispatcher", undefined, prompt, dispatcherPermissions(s));
      const bad = await forbidden(s);
      if (bad.size) return block(s, `The Dispatcher touched forbidden files: ${describe(bad)}. Nothing was pushed.`);
      if (!r.ok) return block(s, `The Dispatcher failed: ${tail(r.text, 1000)}`);
      mkdirSync(dirname(specPath), { recursive: true });
      verdict = checkSpec(read(s, "spec.md"), s.request);
    }
    if ("error" in verdict) {
      problem = verdict.error;
      continue;
    }
    if ("stop" in verdict) return block(s, `${verdict.stop}\nTo go on, start a new feature with your answer in --context.`);
    return true;
  }
  return block(s, `The Dispatcher's spec was rejected twice. ${problem}`);
}

const describe = (bad: Map<string, string>) => [...bad].slice(0, 20).map(([path, why]) => `${path} (${why})`).join(", ");

/** Stuck with nothing pushed. */
function block(s: State, reason: string): false {
  Object.assign(s, { status: "stuck", phase: "blocked", reason });
  save(s);
  return false;
}

/** Stuck; keeps any work as a draft pull request. */
async function stuck(s: State, reason: string) {
  if (!(await hasChanges(s))) return void block(s, reason);
  s.blocked = reason;
  s.phase = "handover";
  save(s);
  await handover(s);
}

function writePullRequest(s: State) {
  const file = join(featureDir(s.name), "pr.md");
  if (existsSync(file)) return file;
  const spec = checkSpec(read(s, "spec.md"), s.request);
  const sections = "sections" in spec ? spec.sections : {};
  const commitList = Bun.spawnSync(["git", "log", "--reverse", "--format=- %s", `${s.baseSha}..HEAD`], { cwd: worktreeDir(s.name), windowsHide: true })
    .stdout.toString().trim();
  const body = [
    s.blocked && `## Stuck\n${s.blocked.split("\n")[0]}`, // never the check output: it may print secrets
    `## Goal\n${sections["Goal"] ?? s.request}`,
    `## What changed\n${[commitList, read(s, "progress.md").trim()].filter(Boolean).join("\n\n")}`,
    `## Assumptions\n${sections["Assumptions"] ?? "-"}`,
    `## Checks run\n${s.config.check.map((c) => `- \`${c}\``).join("\n")}\n${s.blocked ? "Not passing, or not finished." : "All passed."}`,
    s.config.preview && `## Preview\n\`${s.config.preview}\``,
    s.config.deploy && `## Deploy\n\`${s.config.deploy}\` (lazyass never runs this)`,
  ].filter(Boolean).join("\n\n");
  const line = (sections["Goal"] ?? s.request).split("\n")[0]!.replace(/^[-*\s]+/, "");
  const title = line.length <= 72 ? line : line.slice(0, 72).replace(/\s+\S*$/, "") + "...";
  writeFileSync(file + ".title", title);
  writeFileSync(file, body);
  return file;
}

async function publish(s: State): Promise<string> {
  const wt = worktreeDir(s.name);
  const branch = branchOf(s.name);
  const bodyFile = writePullRequest(s);
  const bad = await forbidden(s);
  if (bad.size) throw new Forbidden(describe(bad));
  // Push the exact commit that was just scanned.
  const sha = (await git(wt, ["rev-parse", `refs/heads/${branch}`])).trim();
  await git(wt, ["push", "--quiet", "origin", `${sha}:refs/heads/${branch}`]);
  const gh = Bun.which("gh");
  if (!gh) throw new Error("gh is not on PATH");
  const run = (args: string[]) => exec([gh, ...args], { cwd: wt, timeoutMs: 180_000 });
  const r = await run([
    "pr", "create", "--head", branch, "--base", s.base,
    "--title", readFileSync(bodyFile + ".title", "utf8"), "--body-file", bodyFile,
    ...(s.blocked ? ["--draft"] : []),
  ]);
  let url = /https?:\/\/\S+/.exec(r.out)?.[0];
  if (r.code !== 0) {
    const existing = await run(["pr", "view", branch, "--json", "url", "--jq", ".url"]);
    url = existing.code === 0 ? /https?:\/\/\S+/.exec(existing.out)?.[0] : undefined;
    if (!url) throw new Error(`gh pr create failed: ${r.err.trim() || r.out.trim()}`);
  }
  return url!;
}

class Forbidden extends Error {}

async function handover(s: State) {
  try {
    s.prUrl = await publish(s);
    s.status = s.blocked ? "stuck" : "done";
    s.reason = s.blocked;
  } catch (e: any) {
    if (e instanceof Forbidden) return void block(s, `Forbidden files on the branch: ${e.message}. Nothing was pushed.`);
    s.status = "stuck";
    s.reason = [s.blocked, `Handover failed: ${e.message}\nThe work is on branch ${branchOf(s.name)}. Fix the problem, then: lazyass run ${s.name}`]
      .filter(Boolean).join("\n");
  }
  save(s);
}

async function quick(s: State) {
  if (s.phase === "handover") return handover(s);
  const wt = worktreeDir(s.name);
  await clearIndexLock(wt);
  // Resuming: keep a killed Builder's work, drop a killed setup's or check's leftovers.
  if (s.phase === "setup" || s.phase === "check") await discardNoise(s);
  else if (s.phase === "build") await commitAll(s, "Unfinished work from an interrupted run");

  if (s.phase === "dispatch") {
    if (!(await dispatch(s))) return;
  }
  s.phase = "setup";
  save(s);
  copyFiles(s);
  save(s);
  const broken = await commands(s, s.config.setup);
  if (broken) return stuck(s, `Setup failed. ${broken}`);
  await git(wt, ["reset", "--quiet", "--hard", "HEAD"]); // e.g. a lockfile rewritten by the install
  const copied = new Set(s.copied);
  s.setupFiles = [...new Set([...s.setupFiles, ...(await untracked(wt)).filter((p) => !copied.has(p))])];

  const { attempts } = markdown("recipes/quick.md").meta;
  while (s.attempts < Number(attempts)) {
    s.phase = "build";
    save(s);
    const prompt = [
      `## Spec\n${read(s, "spec.md")}`,
      `## Progress so far\n${read(s, "progress.md") || "Nothing yet."}`,
      `## Check commands (the only ones you may run besides git)\n${s.config.check.join("\n")}`,
      `## Off limits\n${["lazyass.json", ...s.config.offLimits, ...s.config.copy].join("\n")}`,
      s.lastFailure && `## The last attempt failed these checks\n${s.lastFailure}`,
    ].filter(Boolean).join("\n\n");
    const r = await runAgent(s, "builder", s.attempts ? "strong" : undefined, prompt, builderPermissions(s));
    const bad = await forbidden(s);
    if (bad.size) return void block(s, `The Builder touched forbidden files: ${describe(bad)}. Nothing was pushed.`);
    await commitAll(s, r.ok ? "Builder's leftover changes" : "Unfinished work of a failed Builder");
    if (!r.ok) return stuck(s, `The Builder failed: ${tail(r.text, 1000)}`);
    if (!(await hasChanges(s))) return void block(s, `The Builder changed nothing. It said: ${tail(r.text, 1000)}`);
    s.phase = "check";
    save(s);
    const failure = await commands(s, s.config.check);
    await discardNoise(s);
    s.attempts++;
    s.lastFailure = failure;
    if (!failure) {
      s.phase = "handover";
      save(s);
      return handover(s);
    }
    save(s);
  }
  await stuck(s, `Checks still fail after ${attempts} attempts.\n${s.lastFailure}`);
}

export async function run(name: string) {
  const held = lock(name, 3000);
  if (!held) throw new Error(`[${name}] is already running.`);
  try {
    const s = load(name)!;
    if (!(s.status === "running" || (s.status === "stuck" && s.phase === "handover"))) return;
    Object.assign(s, { status: "running", pid: process.pid, reason: undefined });
    save(s);
    try {
      await quick(s);
    } catch (e: any) {
      console.error(e);
      Object.assign(s, { status: "stuck", reason: `lazyass failed: ${e.message}` });
      save(s);
    }
  } finally {
    held.close();
  }
}
