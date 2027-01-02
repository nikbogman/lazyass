// What several commands share.
import { existsSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { LEVELS } from "../config.ts";
import { messageOf } from "../errors.ts";
import { REPO, ROOT } from "../paths.ts";
import { places } from "../run/queue.ts";
import { RECIPES } from "../state.ts";

export const USAGE = `lazyass start [--name <short-name>] [--project <name|path>] [--context <text>] [--recipe ${RECIPES.join("|")}] [--level ${LEVELS.join("|")}] [--from <name>] <request words | ->
lazyass status [name] [--wait]
lazyass steer <name> [--wait] <words | ->
lazyass pause <name> [--now]
lazyass resume <name>
lazyass cancel <name>
lazyass update <name>
lazyass clean
lazyass map [--project <name|path>]
lazyass map check [--project <name|path>] [file.md ...]
lazyass app [--port <n>] [--public <https address> [--listen <ip>]]
lazyass install`;

/** The folder that `--project` names, or the current one. */
export function projectFolder(arg: string | undefined): string {
  if (!arg) return process.cwd();
  const sibling = join(dirname(REPO), arg);
  const dir = !/[\\/]|^\./.test(arg) && existsSync(sibling) ? sibling : resolve(arg);
  if (!existsSync(dir) || !statSync(dir).isDirectory())
    throw new Error(`No project "${arg}": not a folder, and not next to lazyass.`);
  return dir;
}

/** The user's words from the arguments, or stdin with `-`. */
export async function userWords(positionals: string[]): Promise<string> {
  const words = positionals.join(" ") === "-" ? await Bun.stdin.text() : positionals.join(" ");
  return words
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .trim();
}

/**
 * `revive` for a command that waits: it may be killed with its children, so it must not be the parent of a run.
 * A short `lazyass status` in between does the launching.
 */
export async function reviveApart(name: string) {
  await Bun.spawn([process.execPath, join(ROOT, "src", "cli.ts"), "status", name], {
    stdio: ["ignore", "ignore", "ignore"],
    windowsHide: true,
  }).exited;
}

/** What a queued feature waits for. Never throws: with a wrong config.toml it says what is wrong. */
export function queuedText() {
  try {
    const n = places();
    return `${n === 1 ? "1 thread runs" : `${n} threads run`} at a time. It starts by itself when a place is free.`;
  } catch (e) {
    return `It starts once this is fixed: ${messageOf(e)}`;
  }
}
