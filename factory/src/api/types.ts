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
  /** All of it, unless there are `options`: then only what is asked. */
  text: string;
  /** Markdown. */
  why?: string;
  /** The first is recommended. Empty: the answer is typed. */
  options: { label: string; effect: string; example?: string }[];
  /** The `id` of the message whose reply is this question, as its whole text. Missing if it is no reply. */
  message?: string;
};

/** A thread is what the code calls a feature: one request and all work for it. */
export type Thread = {
  name: string;
  /** Short, for people, and plain text of one line. The name, if it has no title yet. Two threads can have the same one. */
  title: string;
  /** The name of its project. Two projects can have the same one. */
  project: string;
  /** As in `/v1/projects`, unless its project is no longer on this computer. */
  projectId: string;
  /** The user's exact words. */
  request: string;
  status: ThreadStatus;
  /** It finished all of its work. A stuck one is `done` too once its draft was merged, but nobody checked that work. */
  isComplete: boolean;
  /** What it is doing, or was doing when it ended. "reading a message": one that woke up finished or stuck work. */
  step: string;
  /** Who works now. */
  agent?: string;
  /**
   * What the agent, `setup` or `check` does right now, and since when it works. `text` is Markdown: fixed words, with a
   * path or a command of the project in backticks. Missing if nothing is known.
   */
  live?: { text: string; since: number };
  /** What can be done now. The page shows a button for each and has no rules of its own. */
  actions: ThreadAction[];
  /**
   * While `waiting`, and while `running` if the work goes on and it can be answered already. A `cancelled` thread has
   * the one that was still open, if nothing else in the thread has it.
   */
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
  /** A usage limit holds up the message that is being read, until then. The work goes on. */
  readsAt?: number;
  /** While `paused`: a message is being read. It stays paused. */
  isBeingRead?: boolean;
  /** The Dispatcher failed at a message. It is read when the thread goes on. */
  unread?: boolean;
  recipe?: string;
  /** Why this recipe. */
  why?: string;
  /** The thread this one builds on. */
  from?: string;
  tasks: { title: string; done: boolean }[];
  /**
   * Oldest first. Without a reply it has not been handled yet. `question`: the one that was open until this message, if
   * no earlier reply is that question. `result`: the finished work that this message was the first to be about since.
   * `isLatest`: `tried` and `screenshots` are of that work, because nothing newer was tried.
   */
  messages: {
    id: string;
    text: string;
    reply?: string;
    question?: string;
    result?: { goal?: string; isLatest: boolean };
  }[];
  /** Other unfinished threads that touch the same files. */
  overlaps: { thread: string; files: string[] }[];
  /** File names, for `/v1/threads/<name>/documents/<file>`: Markdown. */
  documents: string[];
  /** File names, for `/v1/threads/<name>/screenshots/<file>`: PNG. */
  screenshots: string[];
  /** `costUsd` is at API prices, if it is known. */
  runs: { agent: string; step: string; model: string; ms: number; costUsd?: number; ok: boolean }[];
  prUrl?: string;
  /** What GitHub said last about it. Missing until it was asked, which happens once the thread is done or stuck. */
  pullRequest?: "open" | "merged" | "closed";
  /** It was merged or closed while a change to it was built, so it lacks that. `reason` says so. */
  isLeftOut?: boolean;
  /** The thread is stuck, but there is no draft of it, or nobody knows. One of the `notes` says why. */
  isNoDraft?: boolean;
  /** When it was merged. */
  mergedAt?: number;
  /** Its working copy still takes up space on the computer. `POST /v1/clean` removes those of merged threads. */
  hasCopy: boolean;
  updatedAt: number;
};

/** `GET /v1/threads` */
export type Threads = { threads: Thread[] };

/**
 * `GET /v1/events`: server-sent events, by name. `threads` comes first and after each reconnect, and replaces all that
 * was known. Then comes each `thread` that is new or changed, and each one `removed`, also when it can't be read.
 */
export type LiveEvents = { threads: Threads; thread: Thread; removed: { name: string } };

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

export type Project = {
  id: string;
  name: string;
  /** Why no thread can be started in it. */
  problem?: string;
  /** What its config says. Missing if that file is wrong: see `problem`. */
  settings?: {
    /** The commands that prepare a copy, and those that test it. */
    setup: string[];
    check: string[];
    /** Files that are copied along and that agents can't read. */
    copy: string[];
    /** What no agent may change. */
    offLimits: string[];
    /** The commands with which the user tries it, and puts it live. */
    preview?: string;
    deploy?: string;
    /** The lowest level any agent runs at. Missing: each uses its usual one. */
    level?: string;
  };
  /** The screens that its feature map describes, and how many of those changed since. Missing without a map. */
  screens?: { all: number; changed: number } | "unreadable";
};

/**
 * `GET /v1/connections/github` and `/claude`: whether it can be used from this computer. Without `is` that is not known.
 * Asking takes some seconds.
 */
export type Connection = { is?: "connected" | "logged_out" | "not_installed" };

/** `GET /v1/projects`: one per repository. */
export type Projects = { projects: Project[] };

// What is sent with the other requests: JSON, with `Content-Type: application/json`. Fields not named here are refused.
// `id` is a UUID in small letters, as `crypto.randomUUID()` makes them. Sending the same one again does it once.

/** `POST /v1/threads`. Gives a `Changed`. */
export type StartRequest = {
  id: string;
  /** The `id` of a project. */
  project: string;
  request: string;
  /** Without one it is made from the request. */
  name?: string;
  context?: string;
  recipe?: string;
  level?: string;
  /** The name of the thread this one builds on. */
  from?: string;
};

/** `POST /v1/threads/<name>/messages`. Gives a `Changed`. The reply comes later, in the thread. */
export type MessageRequest = { id: string; text: string };

/** `POST /v1/threads/<name>/pause`. Gives a `Changed`. Without `now` it pauses after the current task. */
export type PauseRequest = { now?: boolean };

/** `POST /v1/threads/<name>/resume`, `/cancel` and `/update` give a `Changed`, `POST /v1/clean` gives a `Cleaned`. */
export type EmptyRequest = Record<never, never>;

/** `PATCH /v1/settings`: how many threads run at once. Gives an `Info`. */
export type SettingsRequest = { threads: number };

/** The thread as it is now. `note`: what the user still has to do. */
export type Changed = { thread: Thread; note?: string };

/** What was done with each thread that had something to clean, and what this freed. */
export type Cleaned = {
  threads: { name: string; result: "cleaned" | "skipped" | "not_finished"; why?: string }[];
  freedBytes: number;
};

export type ErrorCode = "invalid" | "not_found" | "name_taken" | "not_allowed" | "project_problem" | "failed";

/** The body of every answer that is not a success. */
export type ApiError = { error: { code: ErrorCode; message: string } };
