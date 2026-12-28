// `steer`, `pause` and `resume`, and what they share with `start` and `cancel`.
import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { ROOT } from "./agents.ts";
import { alive, featureDir, killTree, load, lock, save, type State } from "./state.ts";
import { leave, mailLock, pauseFile } from "./steer.ts";

type Existing = (name: string | undefined) => State;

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
    Object.assign(s, { status: "running", pid: undefined, spawnedAt: Date.now() });
    save(s);
  } finally {
    held.close();
  }
  launch(name);
  return true;
}

export async function steer(args: string[], existing: Existing) {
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

export async function pause(args: string[], existing: Existing) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { now: { type: "boolean" } } });
  const { name } = existing(positionals[0]);
  const mail = mailLock(name);
  let atOnce = false;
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
        Object.assign(now, { status: "paused", limitUntil: undefined });
        save(now);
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

export async function resume(args: string[], existing: Existing) {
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
