// Stopping a feature for good. Its work stays on its branch.
import { rmSync } from "node:fs";

import { branchOf, clearIndexLock, commitAll, discardNoise } from "../branch.ts";
import { isWhole, worktreeDir } from "../paths.ts";
import { exec } from "../process.ts";
import { undoUpdate } from "../run/end.ts";
import { pauseFile } from "../run/mail.ts";
import { leftNoise, update } from "../state.ts";
import { isCleanedUp } from "./allowed.ts";
import { existing, refuse, revive, takeLock } from "./shared.ts";
import { removeWorktree } from "./worktree.ts";

export type Cancelled =
  /** `notClosed`: why its pull request is still open. */
  | { kind: "cancelled"; branch: string; pullRequest?: { url: string; notClosed?: string } }
  | { kind: "already_cancelled" }
  /** It is done, and `clean` removed it. */
  | { kind: "cleaned_up" };

export async function cancel(o: { name: string }): Promise<Cancelled> {
  const { name } = existing(o.name);
  revive(name);
  const held = await takeLock(name);
  try {
    const s = existing(name);
    if (s.status === "cancelled") return { kind: "already_cancelled" };
    // Its run is stopped. If this cancel fails halfway, the next command must not look for that run again.
    // A queued one must not start either.
    if (s.status === "running" || s.status === "queued") update(s, { status: "paused" });
    const wt = worktreeDir(name);
    if (isCleanedUp(s)) return { kind: "cleaned_up" };
    if (isWhole(name)) {
      await clearIndexLock(wt);
      // If this throws, the worktree stays: nothing is lost.
      await undoUpdate(s); // a half-made merge is no work of the feature
      if (leftNoise(s)) await discardNoise(s);
      else await commitAll(s, "Unfinished work, saved by cancel");
    }
    const pullRequest = s.prUrl ? { url: s.prUrl, notClosed: await closePullRequest(s.prUrl, s.project) } : undefined;
    await removeWorktree(s).catch(
      refuse(
        "failed",
        `[${name}] not cancelled yet: its worktree can't be removed. Close what uses it, then cancel again.`,
      ),
    );
    rmSync(pauseFile(name), { force: true });
    update(s, { status: "cancelled", ended: undefined });
    return { kind: "cancelled", branch: branchOf(name), pullRequest };
  } finally {
    held.close();
  }
}

/** Returns why it could not be closed, if it couldn't. */
async function closePullRequest(url: string, project: string): Promise<string | undefined> {
  const gh = Bun.which("gh");
  if (!gh) return "gh is not on PATH";
  const r = await exec([gh, "pr", "close", url], { cwd: project, timeoutMs: 180_000 });
  return r.code === 0 ? undefined : r.err.trim();
}
