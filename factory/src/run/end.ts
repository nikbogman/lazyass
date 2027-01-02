// How a run stops before its last step: paused, stuck, or sent back to the top. And how an update from main is undone.
import { existsSync, rmSync, writeFileSync } from "node:fs";

import { stateFile } from "../agents/files.ts";
import { discardNoise, hasChanges, refOf } from "../branch.ts";
import { git, gitTry } from "../git.ts";
import { worktreeDir } from "../paths.ts";
import { fresh, type State, undoable, update } from "../state.ts";
import { mailLock, pauseFile } from "./mail.ts";

/** The run ends here: paused, waiting or blocked. The state is saved. */
export class Halt extends Error {}
/** The same, but stuck with nothing pushed. `steered` saves that, once no message is left to read. */
export class Blocked extends Halt {}
/** Take the recipe from the top: the direction changed, or only the handover is left. */
export class Redirect extends Error {}
/** An update from main can't be finished. It has to be undone, so nothing about the end is saved yet. */
class UpdateFailed extends Error {}

/** Ends the feature: stuck with nothing pushed. */
export function block(s: State, reason: string): never {
  if (s.updating) throw new UpdateFailed(reason);
  throw new Blocked(reason);
}

/** Ends the feature: stuck, with any work kept as a draft pull request. */
export async function stuck(s: State, reason: string): Promise<never> {
  if (s.updating) throw new UpdateFailed(reason);
  if (!(await hasChanges(s))) block(s, reason);
  update(s, { blocked: reason, phase: "handover" });
  throw new Redirect();
}

/**
 * Puts the branch and the state back to before an update that is going on, if there is one.
 * Git first and one save at the end: killed in between, the update goes on from its merge commit (see `moveBranch`).
 * `patch` is saved in that same save, or alone if there is nothing to undo: what makes the update a failed one.
 */
export async function undoUpdate(s: State, patch?: Parameters<typeof update>[1]) {
  if (!s.updating) {
    if (patch) update(s, patch);
    return;
  }
  const { before, progress } = s.updating;
  const wt = worktreeDir(s.name);
  await git(wt, ["reset", "--quiet", "--hard", before]);
  await discardNoise(s);
  writeFileSync(stateFile(s, "progress.md"), progress);
  update(s, { ...undoable(s.updating), green: true, ...fresh, updating: undefined, ...patch });
}

let readFirst = async () => {};
/** A run that reads messages says here how it reads what is left before it pauses. */
export const beforePause = (read: () => Promise<void>) => (readFirst = read);

export async function pauseIfAsked(s: State) {
  if (!existsSync(pauseFile(s.name))) return;
  await readFirst(); // "paused" is saved last: from then on the run is over
  const mail = mailLock(s.name);
  try {
    if (!existsSync(pauseFile(s.name))) return;
    update(s, { status: "paused" });
    rmSync(pauseFile(s.name), { force: true });
  } finally {
    mail.close();
  }
  throw new Halt();
}

/** How many agents and commands run now that a change can stop. */
let running = 0;

/**
 * Whether there is something that a change can stop now: a step that runs, or a task that was begun and is not done.
 * An update from main and a handover are never cut short. A version before this one did not save where a task began.
 */
export const canStop = (s: State) =>
  !s.ended &&
  !s.blocked &&
  !s.updating &&
  s.phase !== "update" &&
  s.phase !== "handover" &&
  s.begun !== true &&
  (running > 0 || (!!s.begun && !s.green));

/**
 * Once a change that stops is saved, the user was told so: nothing that ends for that task after it counts, even if it
 * ended by itself before anyone looked. Call this before a result is saved as done.
 */
export function leaveIfStopped(s: State) {
  if (s.change?.drop) throw new Redirect();
}

/** Runs an agent or a command that the user's change can stop. */
export async function stoppable<T>(s: State, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  leaveIfStopped(s);
  const stop = new AbortController();
  const look = setInterval(() => s.change?.drop && stop.abort(), 200);
  running++;
  let result: T;
  try {
    result = await work(stop.signal);
  } finally {
    running--;
    clearInterval(look);
  }
  leaveIfStopped(s);
  return result;
}

/**
 * Throws away what the stopped task did: its commits, what is not committed, and its notes. The finished tasks and the
 * files that `copy` and `setup` brought stay. Saved once, at the end: again after a kill, it changes nothing more.
 * `begun` is cleared whenever a task ends and when main is merged, so the reset never goes back past either. It goes
 * there also if the task amended an older commit.
 */
export async function dropStopped(s: State) {
  if (!s.change?.drop) return;
  const job = s.begun;
  if (typeof job === "object") {
    const wt = worktreeDir(s.name);
    // An agent may have checked out something else: no branch but the feature's own is ever moved.
    const head = (await gitTry(wt, ["symbolic-ref", "-q", "HEAD"])).out.trim();
    if (head === refOf(s.name)) {
      if ((await gitTry(wt, ["cat-file", "-e", `${job.from}^{commit}`])).code !== 0)
        throw new Error(
          `The stopped task can't be dropped: the commit it began at, ${job.from}, is gone. Nothing was reset. To keep the branch as it is and end this: lazyass cancel ${s.name}`,
        );
      await git(wt, ["reset", "--quiet", "--hard", job.from, "--"]);
      await discardNoise(s);
      writeFileSync(stateFile(s, "progress.md"), job.progress);
    }
  }
  update(s, { change: { ...s.change, drop: undefined }, ...(job && fresh) });
}

/** Sleeps in short steps, by the clock: a pause works at once and a laptop that slept carries on. */
export async function waitForLimit(s: State, until: number, signal?: AbortSignal) {
  update(s, { status: "running", limitUntil: until });
  while (Date.now() < until) {
    if (signal?.aborted) throw new Redirect();
    await pauseIfAsked(s);
    await Bun.sleep(200);
  }
  update(s, { status: "running", limitUntil: undefined });
}
