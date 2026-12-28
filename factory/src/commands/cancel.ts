// `lazyass cancel`.
import { existsSync, rmSync } from "node:fs";

import { branchOf, clearIndexLock, commitAll, discardNoise } from "../git.ts";
import { exec } from "../process.ts";
import { undoUpdate } from "../run/end.ts";
import { pauseFile } from "../run/mail.ts";
import { isWhole, leftNoise, update, worktreeDir } from "../state.ts";
import { existing, revive, takeLock } from "./shared.ts";
import { removeWorktree } from "./worktree.ts";

export async function cancel(args: string[]) {
  const name = existing(args[0]).name;
  revive(name);
  const held = await takeLock(name);
  try {
    const s = existing(name);
    if (s.status === "cancelled") return console.log(`[${name}] already cancelled.`);
    // Its run is stopped. If this cancel fails halfway, the next command must not look for that run again.
    // A queued one must not start either.
    if (s.status === "running" || s.status === "queued") update(s, { status: "paused" });
    const wt = worktreeDir(name);
    if (s.status === "done" && !existsSync(wt))
      return console.log(`[${name}] is done and cleaned up: nothing to cancel.`);
    if (isWhole(name)) {
      await clearIndexLock(wt);
      // If this throws, the worktree stays: nothing is lost.
      await undoUpdate(s); // a half-made merge is no work of the feature
      if (leftNoise(s)) await discardNoise(s);
      else await commitAll(s, "Unfinished work, saved by cancel");
    }
    const notes: string[] = [];
    if (s.prUrl) {
      const gh = Bun.which("gh");
      const r = gh ? await exec([gh, "pr", "close", s.prUrl], { cwd: s.project, timeoutMs: 180_000 }) : undefined;
      notes.push(
        r?.code === 0 ? `Closed ${s.prUrl}.` : `Could not close ${s.prUrl}: ${r?.err.trim() ?? "gh is not on PATH"}`,
      );
    }
    await removeWorktree(s);
    rmSync(pauseFile(name), { force: true });
    update(s, { status: "cancelled" });
    console.log([`[${name}] cancelled. The work is kept on branch ${branchOf(name)}.`, ...notes].join("\n"));
  } finally {
    held.close();
  }
}
