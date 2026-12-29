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

import { type Check, isFlag, isNumber, isTable, isText, listOf, maybe, oneOf, shape } from "./guards.ts";

export const RECIPES = ["quick", "bugfix", "cleanup", "feature"] as const;
export type Recipe = (typeof RECIPES)[number];
/** How capable a model an agent needs. Ordered from weak to strong: `callAgent` relies on it. */
export const LEVELS = ["standard", "strong", "max"] as const;
export type Level = (typeof LEVELS)[number];
export const isLevel = oneOf(LEVELS);
const PHASES = [
  "dispatch",
  "plan",
  "cause",
  "removals",
  "setup",
  "build",
  "check",
  "review",
  "app",
  "verify",
  "update",
  "handover",
  "blocked",
] as const;

/** `lazyass.toml`. */
export type Config = {
  setup: string[];
  copy: string[];
  check: string[];
  /** A fast command that the Builder may run with file paths added. lazyass never runs it. */
  quickCheck?: string;
  preview?: string;
  deploy?: string;
  offLimits: string[];
  /** The lowest level any agent runs at. `start --level` wins over `lazyass.toml`. */
  level?: Level;
  /** How the Verifier checks a change in the app. */
  verify?: { map: string; start: string; hosts: string[] };
};
export type Finding = { id: string; blocking: boolean; title: string; body: string };
/** Whether the change can be seen in the app: what to look at, or why not. */
export type Visible = { yes: boolean; why: string };
export type Plan = { text: string; tasks: string[]; visible?: Visible };
export type Cause = { text: string; summary: string; noTest?: string; visible?: Visible };
/** What a cleanup may remove. `noTests`: why no test has to be written first. */
export type Removals = { text: string; remove: string; unsure: string; noTests?: string };
/** The test that was seen failing before the fix. */
export type FailingTest = { sha: string; files: string[]; output: string };
/** The last check in the app, of commit `sha`. `passed`: that code needs no new one. */
type AppCheck = { sha: string; passed: boolean } & (
  { notChecked: string } | { report: { tried: string; broken: string; untested: string } }
);

/** An update from main that is going on. See run/update.ts. */
type Updating = {
  /** The branch's commit before it. */
  before: string;
  /** The commit of main that is merged, and the merge commit. */
  main: string;
  merge: string;
  conflicted: string[];
  /** The review stage has begun. */
  reviewing: boolean;
  /** `.lazyass/progress.md` and the rest, as an undo restores them. */
  progress: string;
  base: string;
  baseSha: string;
  reviews: Finding[][];
  fixed: number;
  roundsFrom?: number;
  app?: AppCheck;
  test?: FailingTest;
  addedTests?: { sha: string; files: string[] };
};
/** The last finished update. `movedApp`: the commit the app check was moved to. */
type Updated = { main: string; base?: string; builder: boolean; movedApp?: string };

/** Every status, with what is only there, or always there, in that status. */
export type Status =
  /** `limitUntil`: the run sleeps until then, for a usage limit. */
  | { status: "running"; limitUntil?: number }
  /** Waits for a place. `queuedAt` gives the order. See run/queue.ts. */
  | { status: "queued"; queuedAt: number }
  | { status: "waiting"; question: string }
  | { status: "paused" }
  | { status: "done"; prUrl: string }
  | { status: "stuck"; reason: string }
  | { status: "cancelled" };

type Common = {
  name: string;
  /** The `id` its sender gave the start and a hash of what was asked, so that sending it again starts nothing new. */
  sent?: { id: string; hash: string };
  project: string;
  /** Snapshot taken at start. Never re-read, so agents can't widen their own permissions. */
  config: Config;
  request: string;
  context: string;
  base: string;
  baseSha: string;
  /** `--from`: the name of the feature this one builds on. */
  from?: string;
  phase: (typeof PHASES)[number];
  /** `--recipe` */
  forced?: Recipe;
  recipe?: Recipe;
  /** The Dispatcher's line: the recipe and its reason. */
  why?: string;
  /** Why the Builder of a quick found it too big. It continued as a feature. */
  movedUp?: string;
  // Accepted agent output. The script reads these, never the files in the worktree again.
  spec?: string;
  /** Only a `feature` has one. */
  plan?: Plan;
  /** One per round. What the Verifier finds after a clean review is added to that round. */
  reviews: Finding[][];
  app?: AppCheck;
  /** What a start command that failed said. For the Builder only. */
  appFailure?: string;
  // bugfix: what the Explorer found, whether the checks passed before any change, and the test.
  cause?: Cause;
  checkedBase?: boolean;
  test?: FailingTest;
  // cleanup: what the Explorer listed, with the commit the branch was at then, and the tests added before removing.
  removals?: Removals & { sha: string };
  addedTests?: { sha: string; files: string[] };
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
  /** Why the pull request is a draft. A `done` feature has it if the user merged that draft. */
  blocked?: string;
  prUrl?: string;
  // Updating from main.
  updating?: Updating;
  updated?: Updated;
  /** The feature is stuck only because of a failed update. */
  updateFailed?: boolean;
  /** `lazyass update` started this run. */
  onlyUpdate?: boolean;
  /** Screen files changed since the map last described them, counted at handover. */
  mapDrift?: number;
  // Steering. See steer.ts.
  /** The messages handled so far: the user's exact words and the Dispatcher's reply. */
  messages?: { id: string; words: string; reply: string }[];
  /** The Dispatcher's open question. It stays while the run handles the answer. */
  question?: string;
  /** The direction changed: the Planner has to revise the plan. */
  replan?: boolean;
  /** The reviews before the last change don't count against the limits. */
  roundsFrom?: number;
};

export type State = Common & Status;

const isTexts = listOf(isText);
const isRecipe = oneOf(RECIPES);
const isVisible = maybe(shape<Visible>({ yes: isFlag, why: isText }));
const isNotChecked = shape<{ notChecked: string }>({ notChecked: isText });
const isReport = shape<{ report: { tried: string; broken: string; untested: string } }>({
  report: shape({ tried: isText, broken: isText, untested: isText }),
});
const isAppBase = shape<{ sha: string; passed: boolean }>({ sha: isText, passed: isFlag });

const isReviews = listOf(listOf(shape<Finding>({ id: isText, blocking: isFlag, title: isText, body: isText })));
const isApp = maybe((v): v is AppCheck => isAppBase(v) && (isNotChecked(v) || isReport(v)));
const isTest = maybe(shape<FailingTest>({ sha: isText, files: isTexts, output: isText }));
const isAddedTests = maybe(shape({ sha: isText, files: isTexts }));
const isUpdating = shape<Updating>({
  before: isText,
  main: isText,
  merge: isText,
  conflicted: isTexts,
  reviewing: isFlag,
  progress: isText,
  base: isText,
  baseSha: isText,
  reviews: isReviews,
  fixed: isNumber,
  roundsFrom: maybe(isNumber),
  app: isApp,
  test: isTest,
  addedTests: isAddedTests,
});

const isStatus: { [K in Status["status"]]: Check<Extract<Status, { status: K }>> } = {
  running: shape({ status: oneOf(["running"]), limitUntil: maybe(isNumber) }),
  queued: shape({ status: oneOf(["queued"]), queuedAt: isNumber }),
  waiting: shape({ status: oneOf(["waiting"]), question: isText }),
  paused: shape({ status: oneOf(["paused"]) }),
  done: shape({ status: oneOf(["done"]), prUrl: isText }),
  stuck: shape({ status: oneOf(["stuck"]), reason: isText }),
  cancelled: shape({ status: oneOf(["cancelled"]) }),
};

const isCommon = shape<Common>({
  name: isText,
  sent: maybe(shape({ id: isText, hash: isText })),
  project: isText,
  config: shape<Config>({
    setup: isTexts,
    copy: isTexts,
    check: isTexts,
    quickCheck: maybe(isText),
    preview: maybe(isText),
    deploy: maybe(isText),
    offLimits: isTexts,
    level: maybe(isLevel),
    verify: maybe(shape({ map: isText, start: isText, hosts: isTexts })),
  }),
  request: isText,
  context: isText,
  base: isText,
  baseSha: isText,
  from: maybe(isText),
  phase: oneOf(PHASES),
  forced: maybe(isRecipe),
  recipe: maybe(isRecipe),
  why: maybe(isText),
  movedUp: maybe(isText),
  spec: maybe(isText),
  plan: maybe(shape<Plan>({ text: isText, tasks: isTexts, visible: isVisible })),
  reviews: isReviews,
  app: isApp,
  appFailure: maybe(isText),
  cause: maybe(shape<Cause>({ text: isText, summary: isText, noTest: maybe(isText), visible: isVisible })),
  checkedBase: maybe(isFlag),
  test: isTest,
  removals: maybe(
    shape<Removals & { sha: string }>({
      sha: isText,
      text: isText,
      remove: isText,
      unsure: isText,
      noTests: maybe(isText),
    }),
  ),
  addedTests: isAddedTests,
  task: isNumber,
  fixed: isNumber,
  rejected: maybe(isText),
  specProblem: maybe(isText),
  green: maybe(isFlag),
  attempts: isNumber,
  copied: isTexts,
  setupFiles: isTexts,
  spawnedAt: isNumber,
  pid: maybe(isNumber),
  lastFailure: maybe(isText),
  blocked: maybe(isText),
  prUrl: maybe(isText),
  updating: maybe(isUpdating),
  updated: maybe(shape<Updated>({ main: isText, base: maybe(isText), builder: isFlag, movedApp: maybe(isText) })),
  updateFailed: maybe(isFlag),
  onlyUpdate: maybe(isFlag),
  mapDrift: maybe(isNumber),
  messages: maybe(listOf(shape({ id: isText, words: isText, reply: isText }))),
  question: maybe(isText),
  replan: maybe(isFlag),
  roundsFrom: maybe(isNumber),
});

const isState = (v: unknown): v is State => isCommon(v) && Object.values(isStatus).some((is) => is(v));

function parseState(text: string): State {
  const v: unknown = JSON.parse(text);
  // The first version had no plans and reviews. Earlier ones were also done when `gh` succeeded without printing a URL.
  const s = isTable(v) ? { reviews: [], task: 0, fixed: 0, ...(v.status === "done" ? { prUrl: "" } : {}), ...v } : v;
  if (!isState(s)) throw new Error("it is not the state of a feature");
  return s;
}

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

export type ActionCode = "invalid" | "not_found" | "name_taken" | "not_allowed" | "project_problem" | "failed";

/**
 * A refusal: what was asked can't be done, and why. Any other error is unexpected.
 * `text` goes to whoever asked over HTTP, so it holds only words of lazyass itself: no output of a program, no path of
 * this machine and no address. With any of those there is a `full` message too, which the command prints instead.
 */
export class ActionError extends Error {
  constructor(
    readonly code: ActionCode,
    readonly text: string,
    options: ErrorOptions & { full?: string } = {},
  ) {
    super(options.full ?? text, options);
    this.name = "ActionError";
  }
}

export const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
export const hasCode = (e: unknown, code: string) => e instanceof Error && "code" in e && e.code === code;

export function load(name: string): State | undefined {
  const file = join(featureDir(name), "state.json");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if (hasCode(e, "ENOENT")) return undefined;
    throw e;
  }
  try {
    return parseState(text);
  } catch (e) {
    throw new ActionError("failed", `[${name}] is damaged: its state can't be read.`, {
      full: `${file} is damaged: ${messageOf(e)}`,
      cause: e,
    });
  }
}

export function save(s: State) {
  const file = join(featureDir(s.name), "state.json");
  writeFileSync(file + ".tmp", JSON.stringify(s, null, 2));
  replaceFile(file + ".tmp", file);
}

export function replaceFile(from: string, to: string) {
  for (let i = 0; ; i++) {
    try {
      return renameSync(from, to);
    } catch (e) {
      // Windows refuses the rename while a reader has the file open.
      if (i > 50) throw e;
      Bun.sleepSync(20);
    }
  }
}

/** Changes the state and saves it, in one write. A new status comes with its own fields and drops those of the old one. */
export function update(s: State, patch: Partial<Common> | (Status & Partial<Common>)) {
  if ("status" in patch) Object.assign(s, { limitUntil: undefined, reason: undefined, queuedAt: undefined });
  Object.assign(s, patch);
  save(s);
}

/** The first version had only `quick` and saved no recipe. */
export const recipeOf = (s: State): Recipe => s.recipe ?? "quick";

/** In these phases the project's own commands ran. What they left uncommitted is no work, so it is dropped. */
export const leftNoise = (s: State) => ["setup", "check", "app", "verify"].includes(s.phase);

/** What texts about an update call `base`. Without `--from` it is "main", whatever the default branch is called. */
export const baseName = (s: Pick<State, "from" | "base">) => (s.from ? s.base : "main");

/** What a running feature is doing. */
export function step(s: State): string {
  // The phases of building and reviewing are used as usual while main is merged in.
  if (s.updating || s.phase === "update") {
    const inApp = s.phase === "app" || s.phase === "verify";
    const what = s.phase === "review" ? ", review" : inApp ? ", checking in the app" : "";
    return `updating from ${baseName(s)}${what}` + (s.attempts ? `, attempt ${s.attempts + 1}` : "");
  }
  if (s.phase === "plan") return "planning";
  if (s.phase === "review") return `review, round ${s.reviews.length + 1}`;
  if (s.phase === "cause") return "finding the cause";
  if (s.phase === "app") return "starting the app";
  if (s.phase === "verify") return "checking in the app";
  // A cleanup paused after the list was made is still in the phase of the step before.
  const listed = s.recipe === "cleanup" && s.phase === "removals";
  if (s.phase === "removals" && !s.removals) return "listing what to remove";
  if (s.phase !== "build" && s.phase !== "check" && !listed) return s.phase;
  if (s.recipe === "cleanup") {
    if (!s.removals) return s.checkedBase ? "listing what to remove" : "checking the untouched code";
    const job = s.reviews.length
      ? `fixing, round ${s.reviews.length}`
      : s.addedTests || s.removals.noTests
        ? "removing"
        : "writing missing tests";
    return job + (s.attempts ? `, attempt ${s.attempts + 1}` : "");
  }
  if (s.recipe === "bugfix") {
    const fix = s.reviews.length
      ? `fixing, round ${s.reviews.length}`
      : s.test || s.cause?.noTest
        ? "fixing"
        : "writing a failing test";
    return fix + (s.attempts ? `, attempt ${s.attempts + 1}` : "");
  }
  if (!s.plan) return `${s.phase}, attempt ${s.attempts + 1}`;
  const tasks = s.plan.tasks.length;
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

function isLocked(name: string, file: string): boolean {
  const db = new Database(join(featureDir(name), file));
  try {
    db.query("SELECT count(*) FROM sqlite_master").get(); // a shared lock, so readers don't block each other
    return false;
  } catch {
    return true;
  } finally {
    db.close();
  }
}

/** Whether its process is up: the run, or for a queued one the process that waits for a place. */
export const isUp = (s: State) => isLocked(s.name, s.status === "queued" ? "waiter.db" : "lock.db");

/** Whether the feature has its process, or will in a moment. */
export const alive = (s: State) => isUp(s) || (s.pid === undefined && Date.now() - s.spawnedAt < 30_000); // not locked yet: still starting
