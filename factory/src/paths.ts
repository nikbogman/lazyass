// Where lazyass itself is, and where it keeps what it knows.
import { existsSync, mkdirSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

/** `factory/`: the code, `agents/` and `recipes/`. `skills/` is next to it, in the repo. */
export const ROOT = dirname(import.meta.dir);
export const REPO = dirname(ROOT);

// The real path: agents' "./**" rules don't match through a symlink or a Windows 8.3 short name.
export function home(): string {
  const dir = resolve(process.env.LAZYASS_HOME || join(homedir(), ".lazyass"));
  mkdirSync(dir, { recursive: true });
  return realpathSync.native(dir);
}
export const featureDir = (name: string) => join(home(), "features", name);
export const worktreeDir = (name: string) => join(home(), "worktrees", name);
/** False once a removal has begun: what is left was saved or checked before, and is no longer a checkout. */
export const isWhole = (name: string) => existsSync(join(worktreeDir(name), ".git"));
export const logPath = (name: string) => join(featureDir(name), "log.jsonl");
export const screenshotDir = (name: string) => join(featureDir(name), "screenshots");
export const hasScreenshots = (name: string) =>
  existsSync(screenshotDir(name)) && readdirSync(screenshotDir(name)).length > 0;
