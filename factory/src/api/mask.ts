// Hides where the worktrees are. Agents write such paths too, so every text the API sends goes through here.
import { join } from "node:path";

import { home } from "../state.ts";

const literal = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

/** Replaces the path of any worktree, with either slash, mixed or doubled, and as Git Bash and WSL write a drive. */
export function maskWorktrees(): (text: string) => string {
  const [first = "", ...rest] = join(home(), "worktrees").split(/[\\/]+/);
  const drive = /^([a-z]):$/i.exec(first)?.[1];
  // Without a drive it starts with a slash. Trying each slash of a long row would take seconds, so only the first counts.
  const start = drive ? `(?:${drive}:|(?:/mnt)?/${drive})` : `(?<![\\\\/])${literal(first)}`;
  const root = [start, ...rest.map(literal)].join("[\\\\/]+");
  const path = new RegExp(`${root}(?:[\\\\/]+[a-z0-9-]+)?(?![\\w-])`, process.platform === "win32" ? "gi" : "g");
  return (text) => text.replace(path, "the worktree");
}
