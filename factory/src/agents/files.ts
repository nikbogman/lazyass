// The Markdown that agents are given and write: lazyass's own files, and those of the feature state.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { ROOT, worktreeDir } from "../paths.ts";
import type { State } from "../state.ts";

/** A Markdown file with `key: value` frontmatter. */
export function markdown(path: string): { meta: Record<string, string>; body: string } {
  const text = readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");
  const [, head, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text)!;
  const pairs = head!.split("\n").map((line): [string, string] => {
    const [key = "", value = ""] = line.split(/:\s*/);
    return [key, value];
  });
  return { meta: Object.fromEntries(pairs), body: body!.trim() };
}

/**
 * Feature state stays on this machine: its folder ignores itself. Not the map, which is the project's: a new file of it
 * goes along. Written before each run too, for a feature that an older version started.
 */
export function ignoreState(name: string) {
  const dir = join(worktreeDir(name), ".lazyass");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".gitignore"), "*\n!/map/\n!/map/**\n");
}

/** A file of the feature state in the worktree. */
export const stateFile = (s: State, file: string) => join(worktreeDir(s.name), ".lazyass", file);

export const read = (s: State, file: string) => {
  const path = stateFile(s, file);
  return existsSync(path) ? readFileSync(path, "utf8") : "";
};
