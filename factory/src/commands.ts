// The commands about features and maps. Each takes its own arguments.
import { spawn } from "node:child_process";
import {
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { REPO, ROOT } from "./agents.ts";
import { baseOf, branchOf, clearIndexLock, commitAll, discardNoise, git, gitTry, loadConfig } from "./git.ts";
import { leave, mailLock, messageText, pauseFile, pending } from "./mail.ts";
import { mapCheck, mapStatus } from "./map.ts";
import { run as runFeature } from "./run.ts";
import {
  alive,
  exec,
  featureDir,
  hasCode,
  hasScreenshots,
  home,
  killTree,
  load,
  lock,
  logPath,
  RECIPES,
  save,
  screenshotDir,
  type State,
  step,
  update,
  worktreeDir,
} from "./state.ts";

export const USAGE = `lazyass start [--name <short-name>] [--project <name|path>] [--context <text>] [--recipe ${RECIPES.join("|")}] <request words | ->
lazyass status [name] [--wait]
lazyass steer <name> [--wait] <words | ->
lazyass pause <name> [--now]
lazyass resume <name>
lazyass cancel <name>
lazyass map [--project <name|path>]
lazyass map check [--project <name|path>] [file.md ...]
lazyass install`;

const NAME = /^(?!(con|prn|aux|nul|com\d|lpt\d)$)[a-z0-9][a-z0-9-]{0,49}$/;

function checkName(name: string | undefined): string {
  if (!name || !NAME.test(name))
    throw new Error(`Invalid feature name "${name ?? ""}": use a-z, 0-9 and "-", up to 50 characters.`);
  return name;
}

function existing(name: string | undefined): State {
  const s = load(checkName(name));
  if (!s) throw new Error(`[${name}] no such feature.`);
  return s;
}

async function projectRoot(arg: string | undefined): Promise<string> {
  let dir = process.cwd();
  if (arg) {
    const sibling = join(dirname(REPO), arg);
    dir = !/[\\/]|^\./.test(arg) && existsSync(sibling) ? sibling : resolve(arg);
    if (!existsSync(dir) || !statSync(dir).isDirectory())
      throw new Error(`No project "${arg}": not a folder, and not next to lazyass.`);
  }
  const r = await gitTry(dir, ["rev-parse", "--show-toplevel"]);
  if (r.code !== 0) throw new Error(`${dir} is not in a git repository. Name the project with --project.`);
  return resolve(r.out.trim());
}

/** The user's words from the arguments, or stdin with `-`. */
export async function userWords(positionals: string[]): Promise<string> {
  const words = positionals.join(" ") === "-" ? await Bun.stdin.text() : positionals.join(" ");
  return words
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .trim();
}

/** Starts `lazyass run` as its own process. */
export function launch(name: string) {
  const out = openSync(join(featureDir(name), "run.log"), "a");
  spawn(process.execPath, [join(ROOT, "src", "cli.ts"), "run", name], {
    cwd: featureDir(name),
    detached: true,
    stdio: ["ignore", out, out],
    windowsHide: true,
  }).unref();
  closeSync(out);
}

/** Stops the run, if there is one, and returns the feature's lock. */
export async function takeLock(name: string) {
  let held = lock(name, 0);
  for (let i = 0; !held && i < 50; i++) {
    const { pid } = load(name)!;
    if (pid) await killTree(pid); // the lock is held, so this pid is the live run
    held = lock(name, 200);
  }
  if (!held) throw new Error(`[${name}] could not stop the run.`);
  return held;
}

/** Call with the mail lock, for a feature that has no run. */
function restart(name: string, from: State["status"]) {
  const held = lock(name, 10_000);
  if (!held) return false;
  try {
    const s = load(name)!;
    if (s.status !== from) return false;
    update(s, { status: "running", pid: undefined, spawnedAt: Date.now() });
  } finally {
    held.close();
  }
  launch(name);
  return true;
}

export async function start(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      name: { type: "string" },
      project: { type: "string" },
      context: { type: "string" },
      recipe: { type: "string" },
    },
  });
  const forced = RECIPES.find((r) => r === values.recipe);
  if (values.recipe !== undefined && !forced) throw new Error(`No recipe "${values.recipe}": ${RECIPES.join(", ")}.`);
  const request = await userWords(positionals);
  if (!request) throw new Error(`What should be done?\n${USAGE}`);
  const project = await projectRoot(values.project);
  const config = loadConfig(project);
  const name = checkName(
    values.name ??
      request
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .slice(0, 40)
        .replace(/^-+|-+$/g, ""),
  );

  const duplicate = () => new Error(`[${name}] already exists. Pick another --name.`);
  mkdirSync(join(home(), "features"), { recursive: true });
  try {
    mkdirSync(featureDir(name)); // claims the name
  } catch (e) {
    throw hasCode(e, "EEXIST") ? duplicate() : e;
  }
  const wt = worktreeDir(name);
  let added = false;
  try {
    const { base, baseSha } = await baseOf(project);
    for (const ref of [`refs/heads/${branchOf(name)}`, `refs/remotes/origin/${branchOf(name)}`])
      if ((await gitTry(project, ["rev-parse", "--verify", "-q", ref])).code === 0) throw duplicate();
    mkdirSync(dirname(wt), { recursive: true });
    await git(project, ["worktree", "add", "--quiet", "-b", branchOf(name), wt, baseSha]);
    added = true;
    const context = values.context?.trim() ?? "";
    mkdirSync(join(wt, ".lazyass"), { recursive: true });
    writeFileSync(join(wt, ".lazyass", ".gitignore"), "*\n"); // the folder ignores itself: feature state stays on this machine
    writeFileSync(
      join(wt, ".lazyass", "request.md"),
      `# Request\n\n${request}\n` + (context ? `\n# Context from the chat (not the user's words)\n\n${context}\n` : ""),
    );
    save({
      name,
      project,
      config,
      request,
      context,
      base,
      baseSha,
      status: "running",
      phase: "dispatch",
      forced,
      reviews: [],
      task: 0,
      fixed: 0,
      attempts: 0,
      copied: [],
      setupFiles: [],
      spawnedAt: Date.now(),
    });
  } catch (e) {
    if (added) {
      await gitTry(project, ["worktree", "remove", "--force", wt]);
      await gitTry(project, ["branch", "-D", branchOf(name)]);
    }
    rmSync(featureDir(name), { recursive: true, force: true });
    throw e;
  }
  launch(name);
  console.log(`[${name}] started in ${project}`);
}

function summary(s: State): string {
  if (s.status === "done") return `[${s.name}] done: ${s.prUrl}`;
  if (s.status === "stuck") return `[${s.name}] stuck: ${s.reason!.split("\n")[0]}`;
  if (s.status === "cancelled") return `[${s.name}] cancelled`;
  if (s.status === "waiting") return `[${s.name}] waiting for an answer: ${s.question!.replace(/\s+/g, " ")}`;
  if (s.status === "paused") return `[${s.name}] paused by you, at: ${step(s)}`;
  if (!alive(s)) return `[${s.name}] dead: the run stopped unexpectedly. Continue with: lazyass run ${s.name}`;
  if (s.limitUntil)
    return `[${s.name}] waiting for a usage limit, trying again ${new Date(s.limitUntil).toLocaleString()}: ${step(s)}`;
  if (existsSync(pauseFile(s.name))) return `[${s.name}] pausing after this task: ${step(s)}`;
  return `[${s.name}] running: ${step(s)}`;
}

const details = (s: State) =>
  [
    summary(s),
    s.status === "stuck" && s.reason,
    ...pending(s).map((id) => `Message not handled yet: ${messageText(s.name, id)}`),
    s.why && `Recipe: ${s.why}`,
    s.prUrl && `Pull request: ${s.prUrl}`,
    s.status === "done" &&
      s.mapDrift &&
      `Map: ${s.mapDrift} screen${s.mapDrift > 1 ? "s" : ""} changed since the map last described ${s.mapDrift > 1 ? "them" : "it"}. After merging, see which: lazyass map --project "${s.project}"`,
    `Project: ${s.project}`,
    `Branch: ${branchOf(s.name)}`,
    s.status !== "cancelled" && `Worktree: ${worktreeDir(s.name)}`,
    hasScreenshots(s.name) && `Screenshots: ${screenshotDir(s.name)}`,
    `Log: ${logPath(s.name)}`,
  ]
    .filter(Boolean)
    .join("\n");

export async function status(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { wait: { type: "boolean" } } });
  const [name] = positionals;
  if (name) {
    let s = existing(name);
    while (values.wait && s.status === "running" && alive(s)) {
      await Bun.sleep(500);
      s = existing(name);
    }
    // The run may have finished between reading the state and probing the lock.
    return console.log(details(existing(name)));
  }
  if (values.wait) throw new Error("--wait needs a feature name.");
  const dir = join(home(), "features");
  const all = (existsSync(dir) ? readdirSync(dir).sort() : []).flatMap((n) => load(n) ?? []);
  console.log(all.map(summary).join("\n") || "No features yet.");
}

export async function steer(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { wait: { type: "boolean" } } });
  const [first, ...rest] = positionals;
  const { name } = existing(first);
  const words = await userWords(rest);
  if (!words) throw new Error(`What should [${name}] be told? lazyass steer ${name} <words | ->`);

  const mail = mailLock(name);
  let id: string;
  try {
    const s = existing(name);
    if (s.status === "stuck" && s.reason?.includes("Handover failed:"))
      throw new Error(
        `[${name}] is stuck and can't be steered. Fix the problem in \`lazyass status ${name}\`, then: lazyass run ${name}`,
      );
    if (s.status === "done" || s.status === "stuck" || s.status === "cancelled")
      throw new Error(
        `[${name}] is ${s.status} and can't be steered. Start a new feature: lazyass start --name <new-name> <what to do>`,
      );
    id = leave(name, words);
    if (s.status === "paused") console.log(`[${name}] message saved. It is applied on: lazyass resume ${name}`);
    else if (s.status === "waiting") {
      restart(name, "waiting");
      console.log(`[${name}] message saved; continuing.`);
    } else if (alive(s)) console.log(`[${name}] message saved. It is read before the next step.`);
    else console.log(`[${name}] message saved, but the run stopped unexpectedly. Continue with: lazyass run ${name}`);
  } finally {
    mail.close();
  }

  if (!values.wait) return;
  for (;;) {
    const s = existing(name);
    const live = s.status === "running" && alive(s);
    const done = existing(name); // read after probing: the run may have just ended
    const message = done.messages?.find((m) => m.id === id);
    if (message) return console.log(`[${name}] ${message.reply}`);
    if (done.status === "paused" || (s.status === "running" && !live && done.status === "running")) return;
    if (done.status !== "running" && done.status !== "waiting")
      throw new Error(`[${name}] is ${done.status}; the message was not handled. See: lazyass status ${name}`);
    await Bun.sleep(300);
  }
}

export async function pause(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { now: { type: "boolean" } } });
  const { name } = existing(positionals[0]);
  const mail = mailLock(name);
  let atOnce: boolean;
  try {
    const s = existing(name);
    if (s.status === "paused") return console.log(`[${name}] is already paused. Continue with: lazyass resume ${name}`);
    if (s.status === "waiting")
      return console.log(
        `[${name}] is waiting for an answer, so nothing is running. Answer with: lazyass steer ${name} <words>`,
      );
    if (s.status !== "running") return console.log(`[${name}] is ${s.status}: nothing to pause.`);
    if (values.now || !alive(s)) {
      const held = await takeLock(name);
      try {
        const now = existing(name);
        if (now.status !== "running") return console.log(`[${name}] is ${now.status}: nothing to pause.`);
        update(now, { status: "paused", limitUntil: undefined });
        rmSync(pauseFile(name), { force: true });
      } finally {
        held.close();
      }
      return console.log(`[${name}] paused. Continue with: lazyass resume ${name}`);
    }
    if (existsSync(pauseFile(name))) return console.log(`[${name}] is already pausing after this task.`);
    writeFileSync(pauseFile(name), "");
    atOnce = s.limitUntil !== undefined;
    if (!atOnce) console.log(`[${name}] pausing after this task.`);
  } finally {
    mail.close();
  }
  if (!atOnce) return;
  while (existing(name).status === "running" && alive(existing(name))) await Bun.sleep(100);
  console.log(`[${name}] paused. Continue with: lazyass resume ${name}`);
}

export function resume(args: string[]) {
  const { name } = existing(args[0]);
  const mail = mailLock(name);
  try {
    const s = existing(name);
    if (s.status === "paused" && restart(name, "paused")) return console.log(`[${name}] resumed.`);
    if (s.status === "running" && existsSync(pauseFile(name))) {
      rmSync(pauseFile(name), { force: true });
      return console.log(`[${name}] will not pause.`);
    }
    if (s.status === "waiting")
      return console.log(`[${name}] is not paused: it waits for an answer. Answer with: lazyass steer ${name} <words>`);
    if (s.status === "running" && !alive(s))
      return console.log(`[${name}] is not paused; the run stopped unexpectedly. Continue with: lazyass run ${name}`);
    console.log(`[${name}] is not paused: it is ${s.status}.`);
  } finally {
    mail.close();
  }
}

export async function cancel(args: string[]) {
  const name = existing(args[0]).name;
  const held = await takeLock(name);
  try {
    const s = existing(name);
    if (s.status === "cancelled") return console.log(`[${name}] already cancelled.`);
    const wt = worktreeDir(name);
    if (existsSync(join(wt, ".git"))) {
      await clearIndexLock(wt);
      // If this throws, the worktree stays: nothing is lost.
      if (["setup", "check", "app", "verify"].includes(s.phase)) await discardNoise(s);
      else await commitAll(s, "Unfinished work, saved by cancel");
    }
    const kept = join(wt, ".lazyass");
    if (existsSync(kept)) cpSync(kept, join(featureDir(name), "feature-state"), { recursive: true });
    const notes: string[] = [];
    if (s.prUrl) {
      const gh = Bun.which("gh");
      const r = gh ? await exec([gh, "pr", "close", s.prUrl], { cwd: s.project, timeoutMs: 180_000 }) : undefined;
      notes.push(
        r?.code === 0 ? `Closed ${s.prUrl}.` : `Could not close ${s.prUrl}: ${r?.err.trim() ?? "gh is not on PATH"}`,
      );
    }
    // rmSync removes links without following them; git would delete what a junction points to.
    rmSync(wt, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
    await gitTry(s.project, ["worktree", "remove", "--force", wt]);
    rmSync(pauseFile(name), { force: true });
    update(s, { status: "cancelled", reason: undefined, limitUntil: undefined });
    console.log([`[${name}] cancelled. The work is kept on branch ${branchOf(name)}.`, ...notes].join("\n"));
  } finally {
    held.close();
  }
}

/** What `launch` starts. */
export async function run(args: string[]) {
  const { name } = existing(args[0]);
  await runFeature(name);
  console.log(summary(existing(name)));
}

export async function map(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { project: { type: "string" } } });
  const [sub, ...files] = positionals;
  if (sub !== undefined && sub !== "check") throw new Error(USAGE);
  const project = await projectRoot(values.project);
  await (sub ? mapCheck(project, files) : mapStatus(project));
}
