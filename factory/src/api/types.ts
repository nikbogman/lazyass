// What the API sends. The page uses these types too, so this file imports nothing.
// New fields may appear at any time. Old ones keep their meaning.

export type ThreadStatus =
  | "queued"
  | "running"
  | "waiting"
  | "paused"
  | "done"
  | "stuck"
  | "cancelled"
  /** It should be running, but its process is gone. It can be resumed. */
  | "stopped";

export type ThreadAction = "message" | "pause" | "resume" | "update" | "cancel";

export type Question = {
  text: string;
  why?: string;
  /** The first is recommended. Empty: the answer is typed. */
  options: { label: string; effect: string; example?: string }[];
};

/** A thread is what the code calls a feature: one request and all work for it. */
export type Thread = {
  name: string;
  /** Short, for people. */
  title: string;
  project: string;
  /** The user's exact words. */
  request: string;
  status: ThreadStatus;
  /** What it is doing, or was doing when it ended. */
  step: string;
  /** Who works now. */
  agent?: string;
  /** What can be done now. The page shows a button for each and has no rules of its own. */
  actions: ThreadAction[];
  /** While `waiting`. */
  question?: Question;
  /** While `stuck`: a sentence of lazyass itself, never what a check or an agent said. */
  reason?: string;
  goal?: string;
  /** What was tried in the running app. */
  tried: string[];
  /** What was decided for the user. */
  assumptions: string[];
  /** Where a stuck thread stands. */
  notes: string[];
  /** It sleeps until then, for a usage limit. In milliseconds, like every time here. */
  limitUntil?: number;
  recipe?: string;
  /** Why this recipe. */
  why?: string;
  /** The thread this one builds on. */
  from?: string;
  tasks: { title: string; done: boolean }[];
  /** Oldest first. Without a reply it has not been handled yet. */
  messages: { id: string; text: string; reply?: string }[];
  /** Other unfinished threads that touch the same files. */
  overlaps: { thread: string; files: string[] }[];
  /** File names, for `/v1/threads/<name>/documents/<file>`: Markdown. */
  documents: string[];
  /** File names, for `/v1/threads/<name>/screenshots/<file>`: PNG. */
  screenshots: string[];
  /** `costUsd` is at API prices, if it is known. */
  runs: { agent: string; step: string; model: string; ms: number; costUsd?: number; ok: boolean }[];
  prUrl?: string;
  updatedAt: number;
};

/** `GET /v1/threads` */
export type Threads = { threads: Thread[] };

/** `GET /v1/info` */
export type Info = {
  version: string;
  recipes: string[];
  /** From weak to strong. */
  levels: string[];
  /** How many threads run at once. Missing if the settings file is wrong: see `settingsProblem`. */
  threads?: number;
  settingsProblem?: string;
  /** The names of threads whose files can't be read. They are not in the list of threads. */
  damaged: string[];
};

export type ErrorCode = "invalid" | "not_found" | "name_taken" | "not_allowed" | "project_problem" | "failed";

/** The body of every answer that is not a success. */
export type ApiError = { error: { code: ErrorCode; message: string } };
