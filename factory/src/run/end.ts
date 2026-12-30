// How a run stops before its last step: paused, stuck, or sent back to the top. And how an update from main is undone.
import { existsSync, rmSync, writeFileSync } from "node:fs";

import { stateFile } from "../agents/files.ts";
import { branchOf, discardNoise, hasChanges } from "../branch.ts";
import { messageOf } from "../errors.ts";
import { git } from "../git.ts";
import { worktreeDir } from "../paths.ts";
import { fresh, type State, undoable, update } from "../state.ts";
import { mailLock, pauseFile } from "./mail.ts";

/** The run ends here: paused, waiting or blocked. The state is saved. */
export class Halt extends Error {}
/** Take the recipe from the top: the direction changed, or only the handover is left. */
export class Redirect extends Error {}
/** An update from main can't be finished. It has to be undone, so nothing about the end is saved yet. */
export class UpdateFailed extends Error {}

export async function steered(steps: () => Promise<unknown>) {
  for (;;) {
    try {
      return await steps();
    } catch (e) {
      if (e instanceof Halt) return;
      if (!(e instanceof Redirect)) throw e;
    }
  }
}

/** Ends the feature: stuck with nothing pushed. */
export function block(s: State, reason: string): never {
  if (s.updating) throw new UpdateFailed(reason);
  update(s, { status: "stuck", phase: "blocked", reason });
  throw new Halt();
}

/** Ends the feature: stuck, with any work kept as a draft pull request. */
export async function stuck(s: State, reason: string): Promise<never> {
  if (s.updating) throw new UpdateFailed(reason);
  if (!(await hasChanges(s))) block(s, reason);
  update(s, { blocked: reason, phase: "handover" });
  throw new Redirect();
}

/** The reason when the pull request can't be made. */
export const handoverFailure = (s: State, e: unknown) =>
  `Handover failed: ${messageOf(e)}\nThe work is on branch ${branchOf(s.name)}. Fix the problem, then: lazyass resume ${s.name}`;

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
  update(s, {
    ...undoable(s.updating),
    green: true,
    ...fresh,
    updating: undefined,
    ...patch,
  });
}

export function pauseIfAsked(s: State) {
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

/** Sleeps in short steps, by the clock: a pause works at once and a laptop that slept carries on. */
export async function waitForLimit(s: State, until: number) {
  update(s, { status: "running", limitUntil: until });
  while (Date.now() < until) {
    pauseIfAsked(s);
    await Bun.sleep(200);
  }
  update(s, { status: "running", limitUntil: undefined });
}
