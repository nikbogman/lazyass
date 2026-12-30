// What can be done with a feature as it is now. The actions check these conditions, and the API lists them, so that
// a page needs no rules of its own. An action looks again once it has its lock.
import { existsSync } from "node:fs";

import { alive } from "../lock.ts";
import { isWhole, worktreeDir } from "../paths.ts";
import { pauseFile } from "../run/mail.ts";
import { baseName, FAILED_INSIDE, hasEnded, type State } from "../state.ts";

/** The work is done, but its pull request could not be made. One that did get a draft has `blocked` as its reason. */
export const handoverFailed = (s: State) =>
  s.status === "stuck" && (s.phase === "handover" || s.phase === "update") && s.reason !== s.blocked;

/** An error nobody expected ended its run, at the step it is still in. After an undone update that is `blocked` too. */
const failedInside = (s: State) => s.status === "stuck" && s.reason.startsWith(FAILED_INSIDE) && s.reason !== s.blocked;

/** Its run stopped unexpectedly. */
export const isStopped = (s: State) => s.status === "running" && !alive(s);

/** It works, or will by itself. */
export const isLive = (s: State): s is Extract<State, { status: "running" | "queued" }> =>
  s.status === "running" || s.status === "queued";

/** It was asked to pause after the current task. */
export const isPausing = (s: State) => s.status === "running" && existsSync(pauseFile(s.name));

/** Its run is over, but it can go on from there. */
export const canRestart = (s: State) => isStopped(s) || handoverFailed(s) || failedInside(s);

/** Why it takes no message, if it doesn't. For one that has ended, GitHub and git have a say too: see steer.ts. */
export function whyNoMessage(s: State): "resume_first" | "ended" | undefined {
  if (handoverFailed(s) || failedInside(s)) return "resume_first";
  // The first version saved a finished one without the address of its pull request.
  const canGoOn = isWhole(s.name) && !(s.status === "done" && !s.prUrl);
  if (s.status === "cancelled" || (hasEnded(s) && !canGoOn)) return "ended";
}

/** It is done, and `clean` removed it. */
export const isCleanedUp = (s: State) => s.status === "done" && !existsSync(worktreeDir(s.name));

/** Why this feature's state does not allow an update, if it doesn't. */
export function notFinished(s: State): string | undefined {
  if (s.status === "stuck" && s.updating) return; // the undo of a failed update did not finish
  if (failedInside(s)) return `lazyass itself failed at it. To go on from there: lazyass resume ${s.name}`;
  if (handoverFailed(s)) return `its handover failed. Fix the problem, then: lazyass resume ${s.name}`;
  if (s.status === "done" || (s.status === "stuck" && s.updateFailed)) return;
  if (s.status === "stuck" || s.status === "cancelled")
    return `is ${s.status}: only a finished feature can be updated.`;
  return `is ${s.status}: a run looks at ${baseName(s)} itself before its pull request.`;
}

/** The pull request to update, or why there is none. What GitHub and git say about it comes after this. */
export function updatable(s: State): { why: string } | { prUrl: string } {
  const why = notFinished(s);
  if (why) return { why };
  if (!isWhole(s.name)) return { why: "its worktree is gone." };
  if (!s.prUrl) return { why: "it has no pull request." };
  return { prUrl: s.prUrl };
}

export type Allowed = "message" | "pause" | "resume" | "update" | "cancel";

/** Each action that would do something now. One that stopped can be paused too, but there is nothing to stop. */
export function allowed(s: State): Allowed[] {
  const pausing = isPausing(s);
  const can: Record<Allowed, boolean> = {
    message: !whyNoMessage(s),
    pause: isLive(s) && !isStopped(s) && !pausing,
    resume: s.status === "paused" || canRestart(s) || pausing,
    update: "prUrl" in updatable(s),
    cancel: s.status !== "cancelled" && !isCleanedUp(s),
  };
  return (["message", "pause", "resume", "update", "cancel"] as const).filter((action) => can[action]);
}
