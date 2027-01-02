// What several actions share. An action does the work of one command and returns what happened. It takes checked
// types and never prints, so that something other than the command line can offer it too.
import { closeSync, existsSync, openSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { type ActionCode, ActionError, messageOf } from "../errors.ts";
import { alive, isReaderUp, isUp, lock } from "../lock.ts";
import { featureDir, home, ROOT } from "../paths.ts";
import { killTree } from "../process.ts";
import { takePlace } from "../run/queue.ts";
import { load, type State, update } from "../state.ts";
import { isLive } from "./allowed.ts";
export { type ActionCode, ActionError } from "../errors.ts";

/** What an error from lower down says without anything from outside: its own text, or `otherwise`. */
export const textOf = (e: unknown, otherwise: string) => (e instanceof ActionError ? e.text : otherwise);

/** Turns any error from lower down into a refusal, with `before` in front. For `catch`. `otherwise`: see `textOf`. */
export const refuse =
  (code: ActionCode, otherwise: string, before = "") =>
  (e: unknown): never => {
    throw new ActionError(code, before + textOf(e, otherwise), { full: before + messageOf(e), cause: e });
  };

const NAME = /^(?!(con|prn|aux|nul|com\d|lpt\d)$)[a-z0-9][a-z0-9-]{0,49}$/;

export const isName = (name: string) => NAME.test(name);

export function checkName(name: string | undefined): string {
  if (!name || !isName(name))
    throw new ActionError(
      "invalid",
      `Invalid feature name "${name ?? ""}": use a-z, 0-9 and "-", up to 50 characters.`,
    );
  return name;
}

export function existing(name: string | undefined): State {
  const s = load(checkName(name));
  if (!s) throw new ActionError("not_found", `[${name}] no such feature.`);
  return s;
}

/** Which process was launched, and for which `spawnedAt`: until it is up, nothing else tells that it comes. */
const launched = (name: string) => join(featureDir(name), "launched");

/** Starts `lazyass run` as its own process. */
export function launch(name: string) {
  const out = openSync(join(featureDir(name), "run.log"), "a");
  const run = Bun.spawn([process.execPath, join(ROOT, "src", "cli.ts"), "run", name], {
    cwd: featureDir(name),
    detached: true,
    stdio: ["ignore", out, out],
    windowsHide: true,
  });
  run.unref();
  closeSync(out);
  writeFileSync(launched(name), `${load(name)?.spawnedAt} ${run.pid}`);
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

/** The features for which this holds. A damaged one is left out: `status` says so. */
function featuresThat(hold: (name: string) => boolean): string[] {
  const dir = join(home(), "features");
  return (existsSync(dir) ? readdirSync(dir) : []).filter((name) => {
    try {
      return hold(name);
    } catch {
      return false;
    }
  });
}

/** Launches the process again for every queued feature that lost it, except `skip`. It keeps its position. */
export function revive(skip?: string) {
  featuresThat((name) => name !== skip && reclaim(name)).forEach(launch); // only now that all of them are marked
}

/** Whether `revive` has something to do, for a process that must not be the parent of a run. */
export const needsRevival = () => featuresThat((name) => isLost(load(name))).length > 0;

/** An `id` stands for one request: another one would be lost without a word. */
export const SENT_OTHER = () =>
  new ActionError("not_allowed", "This id was used before, with something else. Send this with an id of its own.");

/** The feature that was started with this `id`. */
export const startedWith = (id: string): State | undefined =>
  featuresThat((name) => load(name)?.sent?.id === id).map(load)[0];

/** Whether its process was launched and is only slow to come up. */
function isComing(s: State): boolean {
  if (!existsSync(launched(s.name))) return false;
  const [spawnedAt, pid] = readFileSync(launched(s.name), "utf8").split(" ").map(Number);
  if (spawnedAt !== s.spawnedAt || !pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Whether the messages of a paused feature are being read, or will be in a moment. */
export const isReading = (s: State) => s.status === "paused" && (isReaderUp(s.name) || isComing(s));

/** Launches the process of a feature that was saved as going on by somebody who was killed before launching it. */
export function relaunch(name: string) {
  const isWithout = (s: State | undefined): s is State =>
    !!s && isLive(s) && s.pid === undefined && !(s.status === "queued" && isUp(s)) && !isComing(s);
  if (!isWithout(load(name))) return;
  const held = lock(name, 1000);
  if (!held) return; // its run has it
  try {
    const s = load(name);
    if (!isWithout(s)) return;
    update(s, { spawnedAt: Date.now() });
  } finally {
    held.close();
  }
  launch(name);
}

/** Stops the run, or the reading of a paused one, if there is one, and returns the feature's lock. */
export async function takeLock(name: string) {
  // Not 0: waiting features look at this lock all the time, and that must not get a process killed.
  let held = lock(name, 100);
  for (let i = 0; !held && i < 50; i++) {
    const s = load(name);
    // Only then is it the run that holds the lock. After a run its pid may belong to any program, and `clean` may hold the lock.
    if (s?.pid && (s.status === "running" || (s.status === "paused" && isReaderUp(name)))) await killTree(s.pid);
    held = lock(name, 200);
  }
  if (!held) throw new ActionError("failed", `[${name}] is busy with another lazyass command. Try again in a moment.`);
  return held;
}

/**
 * Call with the mail lock, for a feature that has no run. Says whether it runs or is queued, if either. `prepare` may
 * change the state, in the same write, or refuse. `held` is its lock, if the caller has it; it is let go here.
 */
export function restart(
  name: string,
  from: State["status"],
  prepare?: (s: State) => boolean,
  held = lock(name, 10_000),
) {
  if (!held) return;
  let got: "running" | "queued";
  try {
    const s = load(name)!;
    if (s.status !== from || prepare?.(s) === false) return;
    got = takePlace(s);
  } finally {
    held.close();
  }
  launch(name);
  return got;
}
