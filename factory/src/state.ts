// Machine state under LAZYASS_HOME, the per-feature lock, and running processes.
import { Database } from "bun:sqlite";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import type { Cause, Visible } from "./agents/parse.ts";
import type { Config } from "./git.ts";

export const RECIPES = ["quick", "bugfix", "feature"] as const;
export type Recipe = (typeof RECIPES)[number];
export type Finding = { id: string; blocking: boolean; title: string; body: string };

export type State = {
  name: string;
  project: string;
  /** Snapshot taken at start. Never re-read, so agents can't widen their own permissions. */
  config: Config;
  request: string;
  context: string;
  base: string;
  baseSha: string;
  status: "running" | "waiting" | "paused" | "done" | "stuck" | "cancelled";
  phase:
    "dispatch" | "plan" | "cause" | "setup" | "build" | "check" | "review" | "app" | "verify" | "handover" | "blocked";
  /** `--recipe` */
  forced?: Recipe;
  recipe?: Recipe;
  /** The Dispatcher's line: the recipe and its reason. */
  why?: string;
  // Accepted agent output. The script reads these, never the files in the worktree again.
  spec?: string;
  plan?: { text: string; tasks: string[]; visible?: Visible };
  /** One per round. What the Verifier finds after a clean review is added to that round. */
  reviews: Finding[][];
  /** The last check in the app, of commit `sha`. `passed`: that code needs no new one. */
  app?: {
    sha: string;
    passed: boolean;
    notChecked?: string;
    report?: { tried: string; broken: string; untested: string };
  };
  /** What a start command that failed said. For the Builder only. */
  appFailure?: string;
  // bugfix: what the Explorer found, whether the checks passed before any change, and the test seen failing.
  cause?: Cause;
  checkedBase?: boolean;
  test?: { sha: string; files: string[]; output: string };
  /** Tasks done, and reviews whose findings are fixed. */
  task: number;
  fixed: number;
  /** Why the current agent's last output was refused. It gets one retry. */
  rejected?: string;
  specProblem?: string;
  /** The checks passed on the code as it is now. */
  green?: boolean;
  /** Failed checks of the current Builder job. */
  attempts: number;
  /** Files `copy` brought into the worktree. */
  copied: string[];
  /** Untracked files `setup` made. Never committed by the script. */
  setupFiles: string[];
  spawnedAt: number;
  pid?: number;
  lastFailure?: string;
  /** Why the pull request is a draft. */
  blocked?: string;
  reason?: string;
  prUrl?: string;
  /** Screen files changed since the map last described them, counted at handover. */
  mapDrift?: number;
  // Steering. See steer.ts.
  /** The messages handled so far: the user's exact words and the Dispatcher's reply. */
  messages?: { id: string; words: string; reply: string }[];
  /** The Dispatcher's open question. */
  question?: string;
  /** The direction changed: the Planner has to revise the plan. */
  replan?: boolean;
  /** The reviews before the last change don't count against the limits. */
  roundsFrom?: number;
  /** The run sleeps until then, for a usage limit. */
  limitUntil?: number;
};

// The real path: agents' "./**" rules don't match through a symlink or a Windows 8.3 short name.
export function home(): string {
  const dir = resolve(process.env.LAZYASS_HOME || join(homedir(), ".lazyass"));
  mkdirSync(dir, { recursive: true });
  return realpathSync.native(dir);
}
export const featureDir = (name: string) => join(home(), "features", name);
export const worktreeDir = (name: string) => join(home(), "worktrees", name);
export const logPath = (name: string) => join(featureDir(name), "log.jsonl");
export const screenshotDir = (name: string) => join(featureDir(name), "screenshots");
export const hasScreenshots = (name: string) =>
  existsSync(screenshotDir(name)) && readdirSync(screenshotDir(name)).length > 0;

export const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
export const hasCode = (e: unknown, code: string) => e instanceof Error && "code" in e && e.code === code;

export function load(name: string): State | undefined {
  try {
    return JSON.parse(readFileSync(join(featureDir(name), "state.json"), "utf8"));
  } catch (e) {
    if (hasCode(e, "ENOENT")) return undefined;
    throw e;
  }
}

export function save(s: State) {
  const file = join(featureDir(s.name), "state.json");
  writeFileSync(file + ".tmp", JSON.stringify(s, null, 2));
  for (let i = 0; ; i++) {
    try {
      return renameSync(file + ".tmp", file);
    } catch (e) {
      // Windows refuses the rename while a reader has the file open.
      if (i > 50) throw e;
      Bun.sleepSync(20);
    }
  }
}

/** Changes the state and saves it, in one write. */
export function update(s: State, patch: Partial<State>) {
  Object.assign(s, patch);
  save(s);
}

/** What a running feature is doing. */
export function step(s: State): string {
  if (s.phase === "plan") return "planning";
  if (s.phase === "review") return `review, round ${s.reviews.length + 1}`;
  if (s.phase === "cause") return "finding the cause";
  if (s.phase === "app") return "starting the app";
  if (s.phase === "verify") return "checking in the app";
  if (s.phase !== "build" && s.phase !== "check") return s.phase;
  if (s.recipe === "bugfix") {
    const fix = s.reviews.length
      ? `fixing, round ${s.reviews.length}`
      : s.test || s.cause!.noTest
        ? "fixing"
        : "writing a failing test";
    return fix + (s.attempts ? `, attempt ${s.attempts + 1}` : "");
  }
  if (s.recipe !== "feature") return `${s.phase}, attempt ${s.attempts + 1}`;
  const tasks = s.plan!.tasks.length;
  const job = s.task < tasks ? `task ${s.task + 1}/${tasks}` : `fixing, round ${s.reviews.length}`;
  return job + (s.attempts ? `, attempt ${s.attempts + 1}` : "");
}

export const logTo = (file: string, entry: object) =>
  appendFileSync(file, JSON.stringify({ time: new Date().toISOString(), ...entry }) + "\n");
export const log = (name: string, entry: object) => logTo(logPath(name), entry);

// The lock is a SQLite transaction: the OS drops it when the process dies, so it can't go stale.
export const lock = (name: string, waitMs: number, file = "lock.db") => lockFile(join(featureDir(name), file), waitMs);

export function lockFile(path: string, waitMs: number): Database | undefined {
  const db = new Database(path);
  try {
    db.exec(`PRAGMA busy_timeout = ${waitMs}`);
    db.exec("BEGIN EXCLUSIVE");
    return db;
  } catch {
    db.close();
  }
}

export function isLocked(name: string): boolean {
  const db = new Database(join(featureDir(name), "lock.db"));
  try {
    db.query("SELECT count(*) FROM sqlite_master").get(); // a shared lock, so readers don't block each other
    return false;
  } catch {
    return true;
  } finally {
    db.close();
  }
}

export const alive = (s: State) => isLocked(s.name) || (s.pid === undefined && Date.now() - s.spawnedAt < 30_000); // not locked yet: still starting
