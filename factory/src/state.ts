// What is saved of a feature: its state and its log.
import { appendFileSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { type Config, isLevel } from "./config.ts";
import { ActionError, hasCode, messageOf } from "./errors.ts";
import { type Check, isFlag, isNumber, isTable, isText, listOf, maybe, oneOf, shape } from "./guards.ts";
import { featureDir, logPath } from "./paths.ts";

export const RECIPES = ["quick", "bugfix", "cleanup", "feature"] as const;
export type Recipe = (typeof RECIPES)[number];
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

export type Finding = { id: string; blocking: boolean; title: string; body: string };
/** Whether the change can be seen in the app: what to look at, or why not. */
export type Visible = { yes: boolean; why: string };
export type Plan = { text: string; tasks: string[]; visible?: Visible };
export type Cause = { text: string; summary: string; noTest?: string; visible?: Visible };
/** What a cleanup may remove. `noTests`: why no test has to be written first. */
export type Removals = { text: string; remove: string; unsure: string; noTests?: string };
/** Tests that were committed, with the last commit. */
export type Tests = { sha: string; files: string[] };
/** The test that was seen failing before the fix. */
type FailingTest = Tests & { output: string };
/**
 * The last check in the app, of commit `sha`. `passed`: that code needs no new one. `before`: the result it is of was
 * finished before the message with this id, which asked for a change. The screenshots are of the same check.
 */
type AppCheck = { sha: string; passed: boolean; before?: string } & (
  { notChecked: string } | { report: { tried: string; broken: string; untested: string } }
);

/** What an update from main changes of the state, and an undo restores. */
type Undoable = Pick<Common, "base" | "baseSha" | "reviews" | "fixed" | "roundsFrom" | "app" | "test" | "addedTests">;
/** An update from main that is going on. See run/update.ts. */
export type Updating = {
  /** The branch's commit before it. */
  before: string;
  /** The commit of main that is merged, and the merge commit. */
  main: string;
  merge: string;
  conflicted: string[];
  /** The review stage has begun. */
  reviewing: boolean;
  /** `.lazyass/progress.md`, as an undo restores it. */
  progress: string;
} & Undoable;
/** The last finished update. `movedApp`: the commit the app check was moved to. */
type Updated = { main: string; base?: string; builder: boolean; movedApp?: string };

/**
 * A change that was read and waits to be applied between two steps. `from`: the id of the first message it is of.
 * `wasDone`: the work was finished when it was asked for. `stop`: it can't be made, which ends the feature; a spec next
 * to it is that of an earlier change that was accepted. `drop`: it makes the current step pointless, so that one is
 * stopped and what its task did is thrown away.
 */
type NewSpec = { spec: string; recipe: Recipe; why: string; title?: string; drop?: boolean };
export type Change = { from: string; wasDone: boolean } & (({ stop: string } & Partial<NewSpec>) | NewSpec);

type Begun = { from: string; progress: string };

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

const isOver = oneOf(["done", "stuck"]);
/** How a feature had ended before a message woke it up. An answer leaves it so. */
type Ended = Extract<Status, { status: "done" | "stuck" }> & Pick<Common, "phase">;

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
  /** What the Dispatcher calls it, for people. Missing until it has, and in states of older versions. */
  title?: string;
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
  addedTests?: Tests;
  /** Tasks done, and reviews whose findings are fixed. */
  task: number;
  fixed: number;
  /** Why the current agent's last output was refused. It gets one retry. */
  rejected?: string;
  specProblem?: string;
  /** The checks passed on the code as it is now. In `failingTest`, for a moment: they ended its task. */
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
  /**
   * The messages handled so far: the user's exact words and the Dispatcher's reply. `question`: the open question that
   * ended with this message. Missing in states of older versions. `goal`: that of the finished work which this message
   * was the first to change, empty if there was none.
   */
  messages?: { id: string; words: string; reply: string; question?: string; goal?: string }[];
  change?: Change;
  /** The id of the message that the open question, or a chain of them, began with. Its outcome doesn't count yet. */
  openFrom?: string;
  /** The Dispatcher could not read a message of this run. It is read when the feature goes on. */
  unread?: boolean;
  /** The work was finished and pushed, and no change to it is made yet. */
  finished?: boolean;
  /**
   * The first Builder of the current task has started: an open question waits until the task is done. `from` and
   * `progress`: the branch's commit and `.lazyass/progress.md` before it. States of older versions have only `true`.
   */
  begun?: boolean | Begun;
  /** The usage limit holds up the message that is being read, until then. */
  readsAt?: number;
  /** A message woke it up and is being read. A change drops this. */
  ended?: Ended;
  /** The commit that a change to finished work started from, until some of that change is pushed as stuck. */
  changedFrom?: string;
  /** The Dispatcher's open question. It stays while the run handles the answer. */
  question?: string;
  /**
   * Where the open question was asked: the id of the message whose reply it is, or "dispatch" if it is no reply. Missing
   * in states of older versions.
   */
  askedBy?: string;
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
const isAppBase = shape<{ sha: string; passed: boolean; before?: string }>({
  sha: isText,
  passed: isFlag,
  before: maybe(isText),
});

const isChangeBase = shape<{ from: string; wasDone: boolean }>({ from: isText, wasDone: isFlag });
const isStop = shape<{ stop: string }>({ stop: isText });
const isNewSpec = shape<NewSpec>({
  drop: maybe(isFlag),
  spec: isText,
  recipe: isRecipe,
  why: isText,
  title: maybe(isText),
});
const isChange = maybe((v): v is Change => isChangeBase(v) && (isStop(v) || isNewSpec(v)));

const isApp = maybe((v): v is AppCheck => isAppBase(v) && (isNotChecked(v) || isReport(v)));
const areUndoable = {
  base: isText,
  baseSha: isText,
  reviews: listOf(listOf(shape<Finding>({ id: isText, blocking: isFlag, title: isText, body: isText }))),
  fixed: isNumber,
  roundsFrom: maybe(isNumber),
  app: isApp,
  test: maybe(shape<FailingTest>({ sha: isText, files: isTexts, output: isText })),
  addedTests: maybe(shape<Tests>({ sha: isText, files: isTexts })),
};
const isUpdating = shape<Updating>({
  before: isText,
  main: isText,
  merge: isText,
  conflicted: isTexts,
  reviewing: isFlag,
  progress: isText,
  ...areUndoable,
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

const isPhased = shape<Pick<Common, "phase">>({ phase: oneOf(PHASES) });
const isEnded = (v: unknown): v is Ended => (isStatus.done(v) || isStatus.stuck(v)) && isPhased(v);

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
  ...areUndoable,
  from: maybe(isText),
  phase: oneOf(PHASES),
  forced: maybe(isRecipe),
  recipe: maybe(isRecipe),
  why: maybe(isText),
  movedUp: maybe(isText),
  spec: maybe(isText),
  title: maybe(isText),
  plan: maybe(shape<Plan>({ text: isText, tasks: isTexts, visible: isVisible })),
  appFailure: maybe(isText),
  cause: maybe(shape<Cause>({ text: isText, summary: isText, noTest: maybe(isText), visible: isVisible })),
  checkedBase: maybe(isFlag),
  removals: maybe(
    shape<Removals & { sha: string }>({
      sha: isText,
      text: isText,
      remove: isText,
      unsure: isText,
      noTests: maybe(isText),
    }),
  ),
  task: isNumber,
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
  messages: maybe(
    listOf(shape({ id: isText, words: isText, reply: isText, question: maybe(isText), goal: maybe(isText) })),
  ),
  change: isChange,
  openFrom: maybe(isText),
  unread: maybe(isFlag),
  finished: maybe(isFlag),
  begun: maybe((v): v is boolean | Begun => isFlag(v) || shape<Begun>({ from: isText, progress: isText })(v)),
  readsAt: maybe(isNumber),
  ended: maybe(isEnded),
  changedFrom: maybe(isText),
  question: maybe(isText),
  askedBy: maybe(isText),
  replan: maybe(isFlag),
});

const isState = (v: unknown): v is State => isCommon(v) && Object.values(isStatus).some((is) => is(v));

function parseState(text: string): State {
  const v: unknown = JSON.parse(text);
  // The first version had no plans and reviews. Earlier ones were also done when `gh` succeeded without printing a URL.
  const s = isTable(v) ? { reviews: [], task: 0, fixed: 0, ...(v.status === "done" ? { prUrl: "" } : {}), ...v } : v;
  if (!isState(s)) throw new Error("it is not the state of a feature");
  return s;
}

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

export const undoable = ({ base, baseSha, reviews, fixed, roundsFrom, app, test, addedTests }: Undoable): Undoable => ({
  base,
  baseSha,
  reviews: [...reviews],
  fixed,
  roundsFrom,
  app,
  test,
  addedTests,
});

/** The id of the message whose reply is the open question, if one is. Older versions didn't save that: there, words tell. */
export const askedInReplyTo = (s: State): string | undefined =>
  s.messages?.findLast((m) => (s.askedBy === undefined ? m.reply === s.question : m.id === s.askedBy))?.id;

/** The open question, unless a reply holds it: then the conversation has it already. */
export const askedApart = (s: State): string | undefined => (askedInReplyTo(s) ? undefined : s.question);

/** The change that the open question is about is not made: the feature that a message woke up is as before. */
export function dropQuestion(s: State) {
  // What was finished is the newest work again, so it is no longer shown above that message.
  const asked =
    s.question !== undefined && s.ended?.status === "done" && s.messages?.findLast((m) => m.goal !== undefined);
  if (asked) asked.goal = undefined;
  s.question = undefined;
  s.askedBy = undefined;
  s.openFrom = undefined;
}

/** How the reason starts when an error nobody expected ended the run. */
export const FAILED_INSIDE = "lazyass failed:";

/** How the reason starts when the pull request was merged or closed while a change to it was built. */
export const LEFT_OUT = /^Its pull request was (?:merged|closed) without the last change\./;
/** The last line of the reason when the pull request is not the draft it should be. */
export const STILL_READY = "Its pull request could not be made a draft and is still marked ready.";
export const MAYBE_READY = "GitHub could not be reached, so its pull request may still be marked ready.";
export const NO_DRAFT = "GitHub allows no draft pull requests here, so none was opened. The work is on its branch.";
/** Splits a reason into what it says without such a line, and that line. */
export function withoutDraft(reason: string): { why: string; line?: string } {
  const line = [STILL_READY, MAYBE_READY, NO_DRAFT].find((l) => reason.endsWith(`\n${l}`));
  return { why: line ? reason.slice(0, -line.length - 1) : reason, line };
}
/** Its work is done, or it is stuck: a message wakes it up. */
export const hasEnded = (s: State): s is Extract<State, { status: "done" | "stuck" }> => isOver(s.status);

/** A Builder's next job starts from here: no attempt was made. */
export const fresh = { attempts: 0, lastFailure: undefined, rejected: undefined, begun: undefined };

/** The first version had only `quick` and saved no recipe. */
export const recipeOf = (s: State): Recipe => s.recipe ?? "quick";

/** What the last review said. Each review repeats the earlier notes that still hold. */
export const lastReview = (s: State) => s.reviews.at(-1) ?? [];

/** The last version of each earlier finding: one that was fixed and returns keeps its id. */
export function earlier(s: State, which: (f: Finding) => boolean): Finding[] {
  const found = s.reviews.flat().filter(which);
  return [...new Map(found.map((f) => [f.id, f])).values()];
}

/** In these phases the project's own commands ran. What they left uncommitted is no work, so it is dropped. */
export const leftNoise = (s: State) => ["setup", "check", "app", "verify"].includes(s.phase);

/** What texts about an update call `base`. Without `--from` it is "main", whatever the default branch is called. */
export const baseName = (s: Pick<State, "from" | "base">) => (s.from ? s.base : "main");

export const logTo = (file: string, entry: object) =>
  appendFileSync(file, JSON.stringify({ time: new Date().toISOString(), ...entry }) + "\n");
export const log = (name: string, entry: object) => logTo(logPath(name), entry);
