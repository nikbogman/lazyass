// What several actions share. An action does the work of one command and returns what happened. It takes checked
// types and never prints, so that something other than the command line can offer it too.
import { closeSync, existsSync, openSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { ROOT } from "../paths.ts";
import { killTree } from "../process.ts";
import { takePlace } from "../run/queue.ts";
import {
  type ActionCode,
  ActionError,
  alive,
  featureDir,
  home,
  load,
  lock,
  messageOf,
  type State,
  update,
} from "../state.ts";

export { type ActionCode, ActionError } from "../state.ts";

/** Turns a plain error from lower down into a refusal. For `catch`. */
export const refuse =
  (code: ActionCode, before = "") =>
  (e: unknown): never => {
    throw new ActionError(code, before + messageOf(e), { cause: e });
  };

/** For a check lower down that refuses with a plain error, such as a wrong config.toml or a busy lock. */
export function orRefuse<T>(check: () => T, code: ActionCode = "failed"): T {
  try {
    return check();
  } catch (e) {
    return refuse(code)(e);
  }
}

const NAME = /^(?!(con|prn|aux|nul|com\d|lpt\d)$)[a-z0-9][a-z0-9-]{0,49}$/;

export function checkName(name: string | undefined): string {
  if (!name || !NAME.test(name))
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

/** The feature that was started with this `id`. */
export const startedWith = (id: string): State | undefined =>
  featuresThat((name) => load(name)?.startId === id).map(load)[0];

/** Launches a run that never came up, because whoever saved the state was killed before it could launch it. */
export function relaunch(s: State) {
  if (s.status === "running" && s.pid === undefined && !alive(s)) launch(s.name);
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
  if (!held) throw new ActionError("failed", `[${name}] is busy with another lazyass command. Try again in a moment.`);
  return held;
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
