// Removing a feature's worktree, for `cancel`, `clean` and a `start` that failed.
import { cpSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";

import { CONFIG_FILES, MAP } from "../config.ts";
import { gitTry } from "../git.ts";
import { featureDir, worktreeDir } from "../paths.ts";
import type { State } from "../state.ts";

/** Keeps the feature state. If this throws, call it again to finish. */
export async function removeWorktree(s: Pick<State, "name" | "project">) {
  const wt = worktreeDir(s.name);
  const kept = join(wt, ".lazyass");
  // Not the config and the map: those are the project's, and on the branch.
  const theirs = [...CONFIG_FILES, MAP].map((path) => join(wt, path));
  const filter = (path: string) => !theirs.includes(path);
  if (existsSync(kept)) cpSync(kept, join(featureDir(s.name), "feature-state"), { recursive: true, filter });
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
