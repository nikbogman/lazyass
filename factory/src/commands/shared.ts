// What several commands share.
import { closeSync, existsSync, openSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { gitTry } from "../git.ts";
import { REPO, ROOT } from "../paths.ts";
import { killTree } from "../process.ts";
import { places, takePlace } from "../run/queue.ts";
import { alive, featureDir, home, LEVELS, load, lock, messageOf, RECIPES, type State, update } from "../state.ts";

export const USAGE = `lazyass start [--name <short-name>] [--project <name|path>] [--context <text>] [--recipe ${RECIPES.join("|")}] [--level ${LEVELS.join("|")}] [--from <name>] <request words | ->
lazyass status [name] [--wait]
lazyass steer <name> [--wait] <words | ->
lazyass pause <name> [--now]
lazyass resume <name>
lazyass cancel <name>
lazyass update <name>
lazyass clean
lazyass map [--project <name|path>]
lazyass map check [--project <name|path>] [file.md ...]
lazyass install`;

const NAME = /^(?!(con|prn|aux|nul|com\d|lpt\d)$)[a-z0-9][a-z0-9-]{0,49}$/;

export function checkName(name: string | undefined): string {
  if (!name || !NAME.test(name))
    throw new Error(`Invalid feature name "${name ?? ""}": use a-z, 0-9 and "-", up to 50 characters.`);
  return name;
}

export function existing(name: string | undefined): State {
  const s = load(checkName(name));
  if (!s) throw new Error(`[${name}] no such feature.`);
  return s;
}

export async function projectRoot(arg: string | undefined): Promise<string> {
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
  Bun.spawn([process.execPath, join(ROOT, "src", "cli.ts"), "run", name], {
    cwd: featureDir(name),
    detached: true,
    stdio: ["ignore", out, out],
    windowsHide: true,
  }).unref();
  closeSync(out);
}

/** Whether a queued feature has lost its waiting process, say in a reboot, so that nothing would start it. */
const isLost = (s: State | undefined): s is State => s?.status === "queued" && !alive(s);

/** Marks a lost feature as starting, under its lock. Then those behind it don't pass it, and nobody else launches it. */
function reclaim(name: string): boolean {
  if (!isLost(load(name))) return false;
  const held = lock(name, 100);
  if (!held) return false; // another command or process is at it
  try {
    const s = load(name);
    if (!isLost(s)) return false;
    update(s, { spawnedAt: Date.now() });
    return true;
  } finally {
    held.close();
  }
}

/** Launches the process again for every queued feature that lost it, except `skip`. It keeps its position. */
export function revive(skip?: string) {
  const dir = join(home(), "features");
  const lost = (existsSync(dir) ? readdirSync(dir) : []).filter((name) => {
    try {
      return name !== skip && reclaim(name);
    } catch {
      return false; // damaged: `status` says so
    }
  });
  lost.forEach(launch); // only now that all of them are marked
}

/**
 * `revive` for a command that waits: it may be killed with its children, so it must not be the parent of a run.
 * A short `lazyass status` in between does the launching.
 */
export async function reviveApart(name: string) {
  await Bun.spawn([process.execPath, join(ROOT, "src", "cli.ts"), "status", name], {
    stdio: ["ignore", "ignore", "ignore"],
    windowsHide: true,
  }).exited;
}

/** Stops the run, if there is one, and returns the feature's lock. */
export async function takeLock(name: string) {
  // Not 0: waiting features look at this lock all the time, and that must not get a process killed.
  let held = lock(name, 100);
  for (let i = 0; !held && i < 50; i++) {
    const s = load(name);
    // Only then is it the run that holds the lock. After a run its pid may belong to any program, and `clean` may hold the lock.
    if (s?.status === "running" && s.pid) await killTree(s.pid);
    held = lock(name, 200);
  }
  if (!held) throw new Error(`[${name}] is busy with another lazyass command. Try again in a moment.`);
  return held;
}

/** The work is done, but its pull request could not be made. One that did get a draft has `blocked` as its reason. */
export const handoverFailed = (s: State) =>
  s.status === "stuck" && (s.phase === "handover" || s.phase === "update") && s.reason !== s.blocked;

/** What a queued feature waits for. Never throws: with a wrong config.toml it says what is wrong. */
export function queuedText() {
  try {
    const n = places();
    return `${n === 1 ? "1 feature runs" : `${n} features run`} at a time. It starts by itself when a place is free.`;
  } catch (e) {
    return `It starts once this is fixed: ${messageOf(e)}`;
  }
}

/** Call with the mail lock, for a feature that has no run. Says whether it runs or is queued, if either. */
export function restart(name: string, from: State["status"]) {
  const held = lock(name, 10_000);
  if (!held) return;
  let got: "running" | "queued";
  try {
    const s = load(name)!;
    if (s.status !== from) return;
    got = takePlace(s);
  } finally {
    held.close();
  }
  launch(name);
  return got;
}
