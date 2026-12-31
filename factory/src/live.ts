// The one line about what an agent, `setup` or `check` does right now. It is in a file of its own in the feature's
// folder, not in state.json: it changes too often. What an agent names is untrusted, so only fixed words, paths that may
// be shown and the project's own commands are written.
import { readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import type { ToolCall } from "./agents/adapter.ts";
import { ignored } from "./branch.ts";
import { isNumber, isText, shape } from "./guards.ts";
import { isUp } from "./lock.ts";
import { featureDir, worktreeDir } from "./paths.ts";
import { matches, offLimits } from "./patterns.ts";
import { replaceFile, type State } from "./state.ts";

export type LiveLine = { text: string; since: number };
const isLive = shape<LiveLine & { pid: number }>({ text: isText, since: isNumber, pid: isNumber });

const fileOf = (name: string) => join(featureDir(name), "live.json");
const EVERY_MS = 1000;

/** The path with its links and short names followed, also of a file that is not there yet. */
function realOf(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(realOf(parent), path.slice(parent.length));
  }
}

/** A path inside the worktree as its own, with "/". Nothing for any other. */
function inside(wt: string, path: string): string | undefined {
  const rel = relative(wt, path);
  const isOut = !rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
  return isOut ? undefined : rel.split(sep).join("/");
}

/** The path as it may be shown, if it may. */
async function shown(s: State, named: string): Promise<string | undefined> {
  const wt = worktreeDir(s.name);
  const path = resolve(wt, named);
  const own = inside(wt, path);
  const real = inside(wt, realOf(path));
  if (own === undefined || real === undefined) return;
  const both = [own, real];
  // Also what would break out of the backticks, or fill the screen.
  if (both.some((p) => p.length > 200 || /[`:\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|[. ](\/|$)/u.test(p))) return;
  const kept = new Set([...s.copied, ...s.setupFiles].map((p) => p.toLowerCase()));
  const hidden = [".git", ...offLimits(s)];
  if (both.some((p) => kept.has(p.toLowerCase()) || hidden.some((pattern) => matches(p, pattern)))) return;
  try {
    // The rules of the main checkout too: an agent can edit the worktree's .gitignore.
    if ((await ignored(s.project, both)).length || (await ignored(wt, both)).length) return;
  } catch {
    return; // git can't answer for a path behind a linked folder
  }
  return own;
}

async function words(s: State, call: ToolCall): Promise<string> {
  if (call.kind === "read" || call.kind === "change") {
    const path = call.path === undefined ? undefined : await shown(s, call.path);
    const verb = call.kind === "read" ? "Reading" : "Changing";
    return path === undefined ? `${verb} a file` : `${verb} \`${path}\``;
  }
  if (call.kind === "run") {
    const { setup, check, quickCheck } = s.config;
    const command = call.command?.trim() ?? "";
    if ([...setup, ...check].includes(command) && !/[`\p{Cc}]/u.test(command)) return `Running \`${command}\``;
    return quickCheck && command.startsWith(`${quickCheck} `) ? "Running a quick check" : "Running a command";
  }
  return { search: "Searching the files", browse: "Trying it in the app", other: "Working" }[call.kind];
}

/** When a line was last written, by any of them. */
let wrote = 0;

/** Never fails: it runs where a failure would stop the work, or lose what an agent answered. */
function remove(file: string) {
  try {
    rmSync(file, { force: true });
  } catch {
    // Another program may hold it, as a virus scanner does on Windows. Emptied, it shows nothing.
    try {
      writeFileSync(file, "");
    } catch {
      // the next line replaces it
    }
  }
}

/** The line of one agent or command, from now until `end`. */
export function liveLine(s: State) {
  // ponytail: one file per feature. Two agents of one feature at once need a line each, or one that says whose it is.
  const file = fileOf(s.name);
  const since = Date.now();
  let latest: ToolCall;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let isOver = false;
  remove(file); // one that was left behind says nothing about this one
  async function write() {
    timer = undefined;
    wrote = Date.now();
    try {
      const text = await words(s, latest);
      if (isOver) return;
      writeFileSync(`${file}.tmp`, JSON.stringify({ pid: process.pid, since, text }));
      replaceFile(`${file}.tmp`, file);
    } catch (e) {
      console.error(e); // a line that is missing stops no work
    }
  }
  return {
    tool(call: ToolCall) {
      latest = call;
      if (!isOver) timer ??= setTimeout(() => void write(), Math.max(0, wrote + EVERY_MS - Date.now()));
    },
    end() {
      isOver = true;
      clearTimeout(timer);
      remove(file);
    },
  };
}

/** What a running feature does now. A file that a run which is gone left behind says nothing. */
export function readLive(s: State): LiveLine | undefined {
  if (s.status !== "running" || s.limitUntil) return;
  try {
    const live: unknown = JSON.parse(readFileSync(fileOf(s.name), "utf8"));
    if (isLive(live) && live.pid === s.pid && isUp(s)) return { text: live.text, since: live.since };
  } catch {
    // there is none
  }
}
