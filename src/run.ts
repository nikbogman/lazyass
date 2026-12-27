// `lazyass run`: takes a feature from where it is to its end.
import { cpSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { dispatcherPermissions, markdown, produce } from "./agents.ts";
import { buildUntilGreen, commands } from "./build.ts";
import { feature, plan } from "./feature.ts";
import { clearIndexLock, commitAll, discardNoise, git, untracked } from "./git.ts";
import { block, handover, stuck } from "./handover.ts";
import { checkSpec } from "./parse.ts";
import { load, lock, save, type State, worktreeDir } from "./state.ts";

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

/** Writes the spec and picks the recipe. False: the feature has ended. */
async function dispatch(s: State): Promise<boolean> {
  s.phase = "dispatch";
  save(s);
  // A spec the Planner sent back stays a feature.
  const forced = s.forced ?? (s.specProblem ? "feature" : undefined);
  const prompt = [
    `## Recipes\n${["quick", "feature"].map((r) => markdown(`recipes/${r}.md`).body).join("\n\n")}`,
    forced && `## Chosen recipe\nUse \`${forced}\`. It was chosen for this request.`,
    `## Request (the user's exact words)\n${s.request}`,
    s.context && `## Context from the chat (not the user's words)\n${s.context}`,
    `## Off limits\n${["lazyass.json", ...s.config.offLimits].join("\n")}`,
    s.specProblem && `## Correct your last spec\nThe Planner read the code and says: ${s.specProblem}`,
  ].filter(Boolean).join("\n\n");
  let spec = "";
  const out = await produce(s, "dispatcher", "spec.md", (text) => checkSpec((spec = text), s.request, forced), prompt, dispatcherPermissions(s));
  if (!out) return false;
  if ("stop" in out) return block(s, `${out.stop}\nTo go on, start a new feature with your answer in --context.`);
  Object.assign(s, { spec, recipe: out.recipe, why: out.why });
  save(s);
  return true;
}

/** Brings the worktree up: copied files and `setup`. False: the feature has ended. */
async function setUp(s: State): Promise<boolean> {
  const wt = worktreeDir(s.name);
  s.phase = "setup";
  save(s);
  copyFiles(s);
  save(s);
  const broken = await commands(s, s.config.setup);
  if (broken) {
    s.green = false;
    await stuck(s, `Setup failed. ${broken}`);
    return false;
  }
  await git(wt, ["reset", "--quiet", "--hard", "HEAD"]); // e.g. a lockfile rewritten by the install
  const copied = new Set(s.copied);
  s.setupFiles = [...new Set([...s.setupFiles, ...(await untracked(wt)).filter((p) => !copied.has(p))])];
  return true;
}

async function quick(s: State) {
  const attempts = Number(markdown("recipes/quick.md").meta.attempts);
  if (!(await buildUntilGreen(s, { attempts, mustChange: true }))) return;
  s.phase = "handover";
  save(s);
  await handover(s);
}

async function recipe(s: State) {
  if (s.phase === "handover") return handover(s);
  await clearIndexLock(worktreeDir(s.name));
  // Resuming: keep a killed Builder's work, drop a killed setup's or check's leftovers.
  if (s.phase === "setup" || s.phase === "check") await discardNoise(s);
  else if (s.phase === "build") await commitAll(s, "Unfinished work from an interrupted run");

  // Twice round if the Planner sends the spec back.
  while (!s.spec || (s.recipe === "feature" && !s.plan)) {
    if (!s.spec && !(await dispatch(s))) return;
    if (s.recipe === "feature" && !(await plan(s))) return;
  }
  if (!(await setUp(s))) return;
  await (s.recipe === "feature" ? feature(s) : quick(s));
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
      await recipe(s);
    } catch (e: any) {
      console.error(e);
      Object.assign(s, { status: "stuck", reason: `lazyass failed: ${e.message}` });
      save(s);
    }
  } finally {
    held.close();
  }
}
