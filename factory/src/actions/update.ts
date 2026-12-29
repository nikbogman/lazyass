// Bringing a finished feature with an open pull request up to date with main, or one with `--from` with its base.
import { branchOf, git, gitTry, uncommitted } from "../git.ts";
import { type Base, baseFor } from "../run/base.ts";
import { undoUpdate } from "../run/end.ts";
import { pullRequest } from "../run/pull-request.ts";
import { takePlace } from "../run/queue.ts";
import { reasonsToUpdate } from "../run/update.ts";
import { baseName, isWhole, lock, messageOf, type State, update, worktreeDir } from "../state.ts";
import { ActionError, existing, handoverFailed, launch, revive } from "./shared.ts";

/** `source`: the branch it is updated from. */
export type Updated =
  | { kind: "updating" | "queued"; source: string }
  /** There is nothing to update, or it can't be done without losing something. `why` goes on after the name. */
  | { kind: "refused"; why: string };

/** Why this feature's state does not allow an update, if it doesn't. */
function notFinished(s: State): string | undefined {
  if (s.status === "stuck" && s.updating) return; // the undo of a failed update did not finish
  if (handoverFailed(s)) return `its handover failed. Fix the problem, then: lazyass resume ${s.name}`;
  if (s.status === "done" || (s.status === "stuck" && s.updateFailed)) return;
  if (s.status === "stuck" || s.status === "cancelled")
    return `is ${s.status}: only a finished feature can be updated.`;
  return `is ${s.status}: a run looks at ${baseName(s)} itself before its pull request.`;
}

/** Why there is nothing to update, or it can't be done without losing something. Else what it is updated from. */
async function refusal(s: State): Promise<{ why: string } | { source: string }> {
  const early = notFinished(s);
  if (early) return { why: early };
  if (!isWhole(s.name)) return { why: "its worktree is gone." };
  if (!s.prUrl) return { why: "it has no pull request." };
  const { state } = await pullRequest(s.project, s.prUrl);
  if (state !== "OPEN") return { why: `its pull request is ${state === "MERGED" ? "merged" : "closed"}.` };

  const wt = worktreeDir(s.name);
  const branch = branchOf(s.name);
  // The merge resets what is checked out.
  if ((await gitTry(wt, ["symbolic-ref", "-q", "--short", "HEAD"])).out.trim() !== branch)
    return { why: `its worktree does not have ${branch} checked out: ${wt}` };
  if (s.status === "stuck" && s.updating) {
    const { reason } = s;
    await undoUpdate(s, { status: "stuck", reason, blocked: reason, updateFailed: true, phase: "handover" });
  }
  const files = await uncommitted(s);
  if (files.length)
    return { why: `uncommitted files in ${wt}: ${files.slice(0, 3).join(", ")}${files.length > 3 ? ", ..." : ""}` };

  let main: Base;
  try {
    main = await baseFor(s);
  } catch (e) {
    if (!s.from) throw e;
    return { why: messageOf(e) };
  }
  const source = baseName({ from: s.from, base: main.base });
  await git(wt, ["fetch", "--quiet", "origin", `refs/heads/${branch}`]);
  if ((await git(wt, ["rev-list", "--count", "HEAD..FETCH_HEAD"])).trim() !== "0")
    return { why: `${branch} on GitHub has commits that the local branch lacks.` };
  // With another base the pull request has to follow, even if nothing has to be merged.
  if (s.from && (main.base !== s.base || main.must)) return { source };
  const reasons = await reasonsToUpdate(s, main.baseSha, main.base);
  if (!reasons) return { why: `${source} has not moved.` };
  if (!reasons.length) return { why: "nothing in it matters to this feature." };
  return { source };
}

export async function updateFeature(o: { name: string }): Promise<Updated> {
  const { name } = existing(o.name);
  revive();
  // Looked at first without the lock: a run holds it.
  const early = notFinished(existing(name));
  if (early) return { kind: "refused", why: early };
  const held = lock(name, 3000);
  if (!held) throw new ActionError("failed", `[${name}] is busy with another lazyass command. Try again in a moment.`);
  let got: "running" | "queued";
  let source: string;
  try {
    const s = existing(name);
    const found = await refusal(s);
    if ("why" in found) return { kind: "refused", why: found.why };
    source = found.source;
    update(s, { onlyUpdate: true, phase: "update" });
    got = takePlace(s);
  } finally {
    held.close();
  }
  launch(name);
  return { kind: got === "running" ? "updating" : "queued", source };
}
