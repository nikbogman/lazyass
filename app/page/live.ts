// What the page knows: every thread, kept up to date by the server, and the projects.
import { useEffect, useSyncExternalStore } from "react";

import type { Changed, Info, LiveEvents, Project, Projects, Thread, Threads } from "../../factory/src/api/types.ts";
import { type Check, isFlag, isNumber, isText, listOf, maybe, oneOf, shape } from "../../factory/src/guards.ts";

const isTexts = listOf(isText);
const isThread = shape<Thread>({
  name: isText,
  title: isText,
  project: isText,
  projectId: isText,
  request: isText,
  status: oneOf(["queued", "running", "waiting", "paused", "done", "stuck", "cancelled", "stopped"]),
  isComplete: isFlag,
  step: isText,
  agent: maybe(isText),
  live: maybe(shape({ text: isText, since: isNumber })),
  actions: listOf(oneOf(["message", "pause", "resume", "update", "cancel"])),
  question: maybe(
    shape({
      text: isText,
      why: maybe(isText),
      options: listOf(shape({ label: isText, effect: isText, example: maybe(isText) })),
      message: maybe(isText),
    }),
  ),
  reason: maybe(isText),
  goal: maybe(isText),
  tried: isTexts,
  assumptions: isTexts,
  notes: isTexts,
  limitUntil: maybe(isNumber),
  readsAt: maybe(isNumber),
  unread: maybe(isFlag),
  isBeingRead: maybe(isFlag),
  recipe: maybe(isText),
  why: maybe(isText),
  from: maybe(isText),
  tasks: listOf(shape({ title: isText, done: isFlag })),
  messages: listOf(
    shape({
      id: isText,
      text: isText,
      reply: maybe(isText),
      question: maybe(isText),
      result: maybe(shape({ goal: maybe(isText), isLatest: isFlag })),
    }),
  ),
  overlaps: listOf(shape({ thread: isText, files: isTexts })),
  documents: isTexts,
  screenshots: isTexts,
  runs: listOf(
    shape({ agent: isText, step: isText, model: isText, ms: isNumber, costUsd: maybe(isNumber), ok: isFlag }),
  ),
  prUrl: maybe(isText),
  pullRequest: maybe(oneOf(["open", "merged", "closed"])),
  isLeftOut: maybe(isFlag),
  isNoDraft: maybe(isFlag),
  mergedAt: maybe(isNumber),
  hasCopy: isFlag,
  updatedAt: isNumber,
});
export const isChanged = shape<Changed>({ thread: isThread, note: maybe(isText) });
const isThreads = shape<Threads>({ threads: listOf(isThread) });
const isCount = shape<{ all: number; changed: number }>({ all: isNumber, changed: isNumber });
const isScreens = (v: unknown): v is NonNullable<Project["screens"]> => v === "unreadable" || isCount(v);
const isProjects = shape<Projects>({
  projects: listOf(
    shape<Project>({
      id: isText,
      name: isText,
      problem: maybe(isText),
      settings: maybe(
        shape({
          setup: isTexts,
          check: isTexts,
          copy: isTexts,
          offLimits: isTexts,
          preview: maybe(isText),
          deploy: maybe(isText),
          level: maybe(isText),
        }),
      ),
      screens: maybe(isScreens),
    }),
  ),
});
export const isInfo = shape<Info>({
  version: isText,
  recipes: isTexts,
  levels: isTexts,
  threads: maybe(isNumber),
  settingsProblem: maybe(isText),
  damaged: isTexts,
});

export type Live = {
  /** By name. Missing until the server has sent them. */
  threads?: ReadonlyMap<string, Thread>;
  /** Missing until the server has answered, which may take some seconds. */
  projects?: Project[];
  /** The kinds of work and the levels there are, and how many threads run at once. Missing until the server has answered. */
  info?: Info;
  /** False from a failure until everything is there again. What was loaded last stays. */
  isConnected: boolean;
  /** The server is there and refuses this browser: it was started again, and knows no earlier login. */
  isLoggedOut?: boolean;
};

let live: Live = { isConnected: true };
const listeners = new Set<() => void>();
function set(change: Partial<Live>) {
  live = { ...live, ...change };
  for (const changed of listeners) changed();
}
const subscribe = (changed: () => void) => {
  listeners.add(changed);
  return () => void listeners.delete(changed);
};
export const useLive = () => useSyncExternalStore(subscribe, () => live);

export const threadNow = (name: string) => live.threads?.get(name);

/** Shows the thread as an action left it, unless the live updates told something newer than `before` already. */
export function take(thread: Thread, before: Thread | undefined) {
  const now = threadNow(thread.name);
  if (live.threads && (now === before || (now && now.updatedAt < thread.updatedAt)))
    set({ threads: new Map(live.threads).set(thread.name, thread) });
}

let infosTaken = 0;
/** What the server said after a change to the settings. An answer that was asked for before it is older. */
export function takeInfo(info: Info) {
  infosTaken++;
  set({ info });
}

export async function read<T>(path: string, is: Check<T>): Promise<T> {
  const response = await fetch(path);
  const body: unknown = await response.json();
  if (!response.ok || !is(body)) throw new Error(`${path} gave no usable answer.`);
  return body;
}

const readProjects = () => read("/v1/projects", isProjects).then(({ projects }) => set({ projects }));

/** Projects have no live updates, so they are asked for with every fresh list of threads and for each new project. */
export async function loadProjects() {
  const taken = infosTaken;
  try {
    await Promise.all([
      readProjects(),
      read("/v1/info", isInfo).then((info) => (taken === infosTaken ? set({ info }) : undefined)),
    ]);
  } catch (e) {
    lost(e);
  }
}

const LOOK_MS = 10_000;
/** For a screen that shows what the user may change elsewhere just now. */
export function useFreshProjects() {
  useEffect(() => {
    let isAsking = false;
    const look = async () => {
      if (isAsking || document.hidden) return;
      isAsking = true;
      await readProjects().catch(lost);
      isAsking = false;
    };
    const onFocus = () => void look();
    const timer = setInterval(onFocus, LOOK_MS);
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, []);
}

const RETRY_MS = 2000;
let source: EventSource | undefined;
let retry: ReturnType<typeof setTimeout> | undefined;

function lost(why?: unknown) {
  if (why !== undefined) console.warn(why);
  source?.close();
  clearTimeout(retry);
  retry = setTimeout(connect, RETRY_MS);
  set({ isConnected: false });
}

export function connect() {
  source?.close();
  clearTimeout(retry);
  const opened = new EventSource("/v1/events");
  source = opened;
  opened.onerror = () => {
    lost();
    // The error doesn't say why.
    void fetch("/v1/info").then(
      ({ status }) => set({ isLoggedOut: status === 401 }),
      () => set({ isLoggedOut: false }),
    );
  };

  function on<K extends keyof LiveEvents>(event: K, is: Check<LiveEvents[K]>, handle: (data: LiveEvents[K]) => void) {
    opened.addEventListener(event, ({ data }: MessageEvent<string>) => {
      const sent: unknown = JSON.parse(data);
      if (is(sent)) handle(sent);
      else lost(`The event "${event}" is not as expected.`);
    });
  }
  on("threads", isThreads, ({ threads }) => {
    set({ threads: new Map(threads.map((t) => [t.name, t])), isConnected: true });
    if (document.hidden) opened.close();
    void loadProjects();
  });
  on("thread", isThread, (thread) => {
    const known = [
      ...(live.projects ?? []).map((p) => p.id),
      ...[...(live.threads?.values() ?? [])].map((t) => t.projectId),
    ];
    set({ threads: new Map(live.threads).set(thread.name, thread) });
    if (!known.includes(thread.projectId)) void loadProjects();
  });
  on("removed", shape({ name: isText }), ({ name }) => {
    const threads = new Map(live.threads);
    threads.delete(name);
    set({ threads });
  });
}

// A browser allows 6 connections to one server, and each open tab would hold one. So a hidden tab lets go of it.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) connect();
  else if (live.threads && live.isConnected) source?.close();
});
