// The Markdown that agents are given and write: lazyass's own files, and those of the feature state.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { ROOT, worktreeDir } from "../paths.ts";
import type { Recipe, State } from "../state.ts";

/** A Markdown file with `key: value` frontmatter. */
export function markdown(path: string): { meta: Record<string, string>; body: string } {
  const text = readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");
  const [, head, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text)!;
  const pair = (line: string): [string, string] => {
    const [key = "", value = ""] = line.split(/:\s*/);
    return [key, value];
  };
  return { meta: Object.fromEntries(head!.split("\n").map(pair)), body: body!.trim() };
}

/** A file of the feature state in the worktree. */
export const stateFile = (s: State, file: string) => join(worktreeDir(s.name), ".lazyass", file);

export const read = (s: State, file: string) => {
  const path = stateFile(s, file);
  return existsSync(path) ? readFileSync(path, "utf8") : "";
};

/** How often a recipe tries: Builders for one job, and rounds of review. */
export function limitsOf(recipe: Recipe) {
  const { attempts, rounds } = markdown(`recipes/${recipe}.md`).meta;
  return { attempts: Number(attempts), rounds: Number(rounds) };
}
