// `lazyass cancel`.
import { cpSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";

import { branchOf, clearIndexLock, commitAll, discardNoise, gitTry } from "../git.ts";
import { exec } from "../process.ts";
import { pauseFile } from "../run/mail.ts";
import { featureDir, update, worktreeDir } from "../state.ts";
import { existing, takeLock } from "./shared.ts";

export async function cancel(args: string[]) {
  const name = existing(args[0]).name;
  const held = await takeLock(name);
  try {
    const s = existing(name);
    if (s.status === "cancelled") return console.log(`[${name}] already cancelled.`);
    const wt = worktreeDir(name);
    if (existsSync(join(wt, ".git"))) {
      await clearIndexLock(wt);
      // If this throws, the worktree stays: nothing is lost.
      if (["setup", "check", "app", "verify"].includes(s.phase)) await discardNoise(s);
      else await commitAll(s, "Unfinished work, saved by cancel");
    }
    const kept = join(wt, ".lazyass");
    if (existsSync(kept)) cpSync(kept, join(featureDir(name), "feature-state"), { recursive: true });
    const notes: string[] = [];
    if (s.prUrl) {
      const gh = Bun.which("gh");
      const r = gh ? await exec([gh, "pr", "close", s.prUrl], { cwd: s.project, timeoutMs: 180_000 }) : undefined;
      notes.push(
        r?.code === 0 ? `Closed ${s.prUrl}.` : `Could not close ${s.prUrl}: ${r?.err.trim() ?? "gh is not on PATH"}`,
      );
    }
    // rmSync removes links without following them; git would delete what a junction points to.
    rmSync(wt, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
    await gitTry(s.project, ["worktree", "remove", "--force", wt]);
    rmSync(pauseFile(name), { force: true });
    update(s, { status: "cancelled", reason: undefined, limitUntil: undefined });
    console.log([`[${name}] cancelled. The work is kept on branch ${branchOf(name)}.`, ...notes].join("\n"));
  } finally {
    held.close();
  }
}
