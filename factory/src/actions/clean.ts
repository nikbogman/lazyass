// Removing the worktrees and branches of features whose pull request is merged.
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { branchOf, uncommitted } from "../branch.ts";
import { messageOf } from "../errors.ts";
import { git, gitTry } from "../git.ts";
import { lock } from "../lock.ts";
import { home, isWhole, worktreeDir } from "../paths.ts";
import { pullRequest } from "../run/pull-request.ts";
import { dropQuestion, load, type State, update } from "../state.ts";
import { isLive } from "./allowed.ts";
import { revive, textOf } from "./shared.ts";
import { removeWorktree } from "./worktree.ts";

/** `text`: the same as `why`, but without anything from outside, as in `ActionError`. */
type Why = { why: string; text: string };

export type Cleaned = { name: string } &
  /** `keptBranch`: its branch, if that could not be deleted. */
  (
    | { kind: "cleaned"; keptBranch?: string }
    | ({ kind: "skipped" } & Why)
    /** A program has the worktree open. Cleaning again finishes it. */
    | ({ kind: "not_finished"; worktree: string } & Why)
  );

const plain = (why: string): Why => ({ why, text: why });

/** Whether a copied file is no longer the same as the project's own. */
function edited(copy: string, original: string): boolean {
  if (!existsSync(copy)) return false;
  return !existsSync(original) || !readFileSync(copy).equals(readFileSync(original));
}

/** Why removing the worktree and the branch would lose work, if it would. */
async function unsaved(s: State, merged: string): Promise<Why | undefined> {
  const wt = worktreeDir(s.name);
  const tips = [
    (await gitTry(s.project, ["rev-parse", "-q", "--verify", `refs/heads/${branchOf(s.name)}`])).out.trim(),
  ];
  if (isWhole(s.name)) {
    const files = await uncommitted(s);
    for (const p of s.copied) if (edited(join(wt, p), join(s.project, p))) files.push(p);
    if (files.length)
      return {
        why: `uncommitted files in ${wt}: ${files.slice(0, 3).join(", ")}${files.length > 3 ? ", ..." : ""}.`,
        text: "there are uncommitted files in its worktree.",
      };
    tips.push((await git(wt, ["rev-parse", "HEAD"])).trim()); // not on the branch, if the user checked out something else
  }
  for (const tip of new Set(tips)) {
    if (!tip || tip === merged) continue;
    // The pull request may have got commits elsewhere, such as GitHub's "Update branch".
    if ((await gitTry(s.project, ["cat-file", "-e", `${merged}^{commit}`])).code !== 0)
      await gitTry(s.project, ["fetch", "--quiet", "origin", merged]);
    if ((await gitTry(s.project, ["merge-base", "--is-ancestor", tip, merged])).code !== 0)
      return plain(`branch ${branchOf(s.name)} has commits that are not in the merged pull request.`);
  }
}

/** What removing a folder frees. A file with other hard links, as `bun install` makes them, frees nothing. */
function bytesIn(dir: string): number {
  let sum = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) sum += bytesIn(path);
    else {
      const { size, nlink } = lstatSync(path);
      if (nlink === 1) sum += size;
    }
  }
  return sum;
}

/** Returns nothing for a feature that has nothing to clean. */
async function cleanOne(name: string): Promise<{ outcome: Cleaned; freed: number } | undefined> {
  const eligible = () => {
    const s = load(name);
    // One that waits may only have asked back about a change to finished work.
    if (
      !s?.prUrl ||
      !(s.status === "done" || s.status === "stuck" || (s.status === "waiting" && s.ended)) ||
      !existsSync(worktreeDir(name))
    )
      return;
    return { s, prUrl: s.prUrl };
  };
  if (!eligible()) return;
  const skipped = (why: Why) => ({ outcome: { name, kind: "skipped" as const, ...why }, freed: 0 });
  const held = lock(name, 1000);
  if (!held) {
    // Another clean or any other command may hold the lock too.
    const now = load(name);
    const text = now && isLive(now) ? "it is running." : "something else is busy with it. Try again in a moment.";
    return skipped({ why: "it is running.", text });
  }
  try {
    const found = eligible();
    if (!found) return;
    const { s, prUrl } = found;
    const pr = await pullRequest(s.project, prUrl);
    if (pr.state === "OPEN") return skipped(plain("its pull request is still open."));
    if (pr.state !== "MERGED")
      return skipped({
        why: `its pull request was closed without merging. To remove it: lazyass cancel ${name}.`,
        text: "its pull request was closed without merging. To remove it too, cancel the thread.",
      });
    const why = await unsaved(s, pr.head);
    if (why) return skipped(why);
    // Merged is delivered. And a stuck feature could be run again, which needs the worktree.
    // `blocked` stays, or takes the reason: nobody checked that the work is complete.
    if (s.status === "waiting" && s.ended) {
      dropQuestion(s);
      update(s, { ...s.ended, ended: undefined });
    }
    if (s.status === "stuck") update(s, { status: "done", prUrl, blocked: s.blocked ?? s.reason });
    let freed = 0;
    try {
      freed = bytesIn(worktreeDir(name));
    } catch {
      // only for the total
    }
    try {
      await removeWorktree(s);
    } catch (e) {
      const text = "its working copy can't be removed. Close what uses it, then choose Remove again.";
      return {
        outcome: { name, kind: "not_finished", why: messageOf(e), text, worktree: worktreeDir(name) },
        freed: 0,
      };
    }
    const branch = branchOf(name);
    const kept =
      (await gitTry(s.project, ["rev-parse", "-q", "--verify", `refs/heads/${branch}`])).code === 0 &&
      (await gitTry(s.project, ["branch", "-D", branch])).code !== 0;
    return { outcome: { name, kind: "cleaned", keptBranch: kept ? branch : undefined }, freed };
  } finally {
    held.close();
  }
}

/**
 * The outcome of every feature that had something to clean, and the bytes this freed. `onOutcome` gets each one as
 * soon as it is there: if this is killed halfway, nothing else tells what was removed.
 */
export async function clean(
  o: { onOutcome?: (outcome: Cleaned) => void } = {},
): Promise<{ outcomes: Cleaned[]; freed: number }> {
  revive();
  const dir = join(home(), "features");
  const outcomes: Cleaned[] = [];
  let freed = 0;
  for (const name of existsSync(dir) ? readdirSync(dir).sort() : []) {
    const done = await cleanOne(name).catch((e: unknown) => ({
      outcome: { name, kind: "skipped" as const, why: messageOf(e), text: textOf(e, "it could not be checked.") },
      freed: 0,
    }));
    if (!done) continue;
    freed += done.freed;
    outcomes.push(done.outcome);
    o.onOutcome?.(done.outcome);
  }
  return { outcomes, freed };
}
