// Removing a feature's worktree, for `cancel`, `clean` and a `start` that failed.
import { cpSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";

import { gitTry } from "../git.ts";
import { featureDir, type State, worktreeDir } from "../state.ts";

/** False once a removal has begun: what is left was saved or checked before, and is no longer a checkout. */
export const isWhole = (name: string) => existsSync(join(worktreeDir(name), ".git"));

/** Keeps the feature state. If this throws, call it again to finish. */
export async function removeWorktree(s: Pick<State, "name" | "project">) {
  const wt = worktreeDir(s.name);
  const kept = join(wt, ".lazyass");
  if (existsSync(kept)) cpSync(kept, join(featureDir(s.name), "feature-state"), { recursive: true });
  rmSync(join(wt, ".git"), { force: true }); // first: see isWhole
  for (let i = 0; ; i++) {
    try {
      // rmSync removes links without following them; git would delete what a junction points to.
      rmSync(wt, { recursive: true, force: true });
      break;
    } catch (e) {
      // Windows can't remove what a program has open. Bun ignores rmSync's own maxRetries for that.
      if (i === 20) throw e;
      await Bun.sleep(200);
    }
  }
  // Twice --force: git locks a worktree while it makes it, and `start` may have been killed then.
  await gitTry(s.project, ["worktree", "remove", "--force", "--force", wt]);
}
