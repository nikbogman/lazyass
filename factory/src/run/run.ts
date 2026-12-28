// `lazyass run`: takes a feature from where it is to its end.
import { cpSync, lstatSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

import { AGENTS, chosenRecipe, markdown, produce, stateFile } from "../agents/agents.ts";
import { blocks, contextPart, offLimitsPart, requestPart, said } from "../agents/prompt.ts";
import { clearIndexLock, commitAll, discardNoise, git, untracked, zlist } from "../git.ts";
import { bugfix } from "../recipes/bugfix.ts";
import { buildUntilGreen, commands } from "../recipes/build.ts";
import { cleanup } from "../recipes/cleanup.ts";
import { feature, plan } from "../recipes/feature.ts";
import { isWhole, leftNoise, load, lock, messageOf, RECIPES, save, type State, update, worktreeDir } from "../state.ts";
import { block, steered, stuck } from "./end.ts";
import { handover } from "./handover.ts";
import { pauseFile, pending } from "./mail.ts";
import { enter, seemsFree } from "./queue.ts";
import { ask, between } from "./steer.ts";

async function copyFiles(s: State) {
  const wt = worktreeDir(s.name);
  const tracked = new Set(zlist(await git(wt, ["ls-files", "-z"])));
  const root = realpathSync(s.project);
  const copied = new Set(s.copied);
  for (const pattern of s.config.copy) {
    const found = [...new Bun.Glob(pattern).scanSync({ cwd: s.project, dot: true, onlyFiles: false })];
    for (const match of found) {
      const isDir = lstatSync(join(s.project, match)).isDirectory();
      const files = isDir
        ? [...new Bun.Glob("**").scanSync({ cwd: join(s.project, match), dot: true })].map((f) => join(match, f))
        : [match];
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

/** Writes the spec and picks the recipe. */
async function dispatch(s: State) {
  update(s, { phase: "dispatch" });
  const forced = chosenRecipe(s);
  const prompt = blocks(
    `## Recipes\n${RECIPES.map((r) => markdown(`recipes/${r}.md`).body).join("\n\n")}`,
    forced && `## Chosen recipe\nUse \`${forced}\`. It was chosen for this request.`,
    s.config.level &&
      "## Chosen level\nHow strong a model the agents use is settled. If the request asks for that too, it is done: leave it out of the work.",
    requestPart(s),
    contextPart(s),
    said(s),
    offLimitsPart(s, ["lazyass.toml", ...s.config.offLimits]),
    s.specProblem && `## Correct your last spec\nThe Planner read the code and says: ${s.specProblem}`,
  );
  const out = await produce(s, AGENTS.dispatcher, prompt);
  if ("stop" in out && /^question:/i.test(out.stop)) {
    rmSync(stateFile(s, "spec.md"), { force: true }); // or the next Dispatcher step would keep it
    return ask(s, out.stop.replace(/^question:\s*/i, ""));
  }
  if ("stop" in out) block(s, `${out.stop}\nTo go on, start a new feature with your answer in --context.`);
  update(s, { spec: out.spec, recipe: out.recipe, why: out.why });
}

/** Brings the worktree up: copied files and `setup`. */
async function setUp(s: State) {
  const wt = worktreeDir(s.name);
  update(s, { phase: "setup" });
  await copyFiles(s);
  save(s);
  const broken = await commands(s, s.config.setup);
  if (broken) {
    s.green = false;
    await stuck(s, `Setup failed. ${broken}`);
  }
  await git(wt, ["reset", "--quiet", "--hard", "HEAD"]); // e.g. a lockfile rewritten by the install
  const copied = new Set(s.copied);
  s.setupFiles = [...new Set([...s.setupFiles, ...(await untracked(wt)).filter((p) => !copied.has(p))])];
}

async function quick(s: State) {
  const attempts = Number(markdown("recipes/quick.md").meta.attempts);
  // A chosen quick stays one: the user asked for less.
  await buildUntilGreen(s, { attempts, mustChange: true, mayMoveUp: s.forced !== "quick" });
}

async function recipe(s: State) {
  await clearIndexLock(worktreeDir(s.name));
  if (s.question) await between(s); // the answer comes first
  if (s.phase === "handover") return handover(s);
  // Resuming: keep a killed Builder's work, drop a killed setup's or check's leftovers.
  if (leftNoise(s)) await discardNoise(s);
  else if (s.phase === "build") await commitAll(s, "Unfinished work from an interrupted run");

  // Twice round if the Planner sends the spec back.
  while (!s.spec || (s.recipe === "feature" && (!s.plan || s.replan))) {
    if (!s.spec) await dispatch(s);
    if (s.recipe === "feature") await plan(s);
  }
  await setUp(s);
  // Only a feature has a plan, and by now it has one.
  const steps = s.recipe === "bugfix" ? bugfix : s.recipe === "cleanup" ? cleanup : quick;
  await (s.plan ? feature(s, s.plan) : steps(s));
  update(s, { phase: "handover" });
  await handover(s);
}

/** The run itself, once the feature has its place. */
async function work(s: State) {
  try {
    await steered(() => recipe(s));
  } catch (e) {
    console.error(e);
    update(s, { status: "stuck", reason: `lazyass failed: ${messageOf(e)}` });
  }
}

/** Waits in the queue if it has to, then runs. */
export async function run(name: string) {
  // Held while this process waits for a place. It is what makes a queued feature alive.
  let waiter: ReturnType<typeof lock>;
  try {
    for (let first = true; ; first = false) {
      if (!first) {
        await Bun.sleep(500);
        const s = load(name);
        if (s?.status !== "queued") return; // paused or cancelled, or another process runs it
        if (!seemsFree(s)) continue;
      }
      const held = lock(name, first ? 3000 : 100);
      if (!held) {
        if (first) throw new Error(`[${name}] is already running.`);
        continue; // a command has it for a moment
      }
      try {
        const s = load(name);
        if (!s) throw new Error(`[${name}] no such feature.`);
        const answered = s.status === "waiting" && pending(s).length > 0;
        const wanted = s.status === "running" || s.status === "queued" || answered;
        if (!(wanted || (s.status === "stuck" && s.phase === "handover"))) return;
        if (s.status === "stuck") rmSync(pauseFile(name), { force: true }); // left over from before it got stuck
        if (!isWhole(name)) {
          const reason = `Its worktree is incomplete: a cancel did not finish. Close what uses ${worktreeDir(name)}, then: lazyass cancel ${name}`;
          return update(s, { status: "stuck", reason });
        }
        if (enter(s)) {
          waiter?.close();
          waiter = undefined;
          return await work(s);
        }
      } finally {
        held.close();
      }
      // A little patience: whoever asks whether it is alive holds the file for a moment.
      waiter ??= lock(name, 100, "waiter.db");
      if (!waiter) return; // another process waits for this feature
    }
  } finally {
    waiter?.close();
  }
}
