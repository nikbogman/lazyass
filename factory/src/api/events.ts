// `GET /v1/events`: every thread first, then each one that changed, whoever changed it. The state files are the only
// source, so they are looked at again and again, once for all listeners. Without a listener nothing is done at all.
import { projectNames } from "../actions/projects.ts";
import { jsonOf } from "./answer.ts";
import { askGitHub } from "./pull-requests.ts";
import { all, tell } from "./read.ts";
import type { LiveEvents, Thread } from "./types.ts";

const LOOK_MS = 1000;
const BEAT_MS = 15_000;
const ASK_MS = 5 * 60_000;
/** Git tells which project a folder is, and that hardly ever changes. */
const NAMES_MS = 60_000;

const encoder = new TextEncoder();
const written = <K extends keyof LiveEvents>(event: K, data: LiveEvents[K]) =>
  `event: ${event}\ndata: ${jsonOf(data)}\n\n`;
const everything = (threads: Map<string, Thread>) => written("threads", { threads: [...threads.values()] });

/** The live updates of one server. `onLook` runs before each look at the files. */
export function liveUpdates(onLook: () => void) {
  type Listener = ReadableStreamDefaultController<Uint8Array>;
  const listeners = new Set<Listener>();
  /** What every listener has by now. Missing until the first look is done. */
  let known: Map<string, Thread> | undefined;
  let damagedBefore: string[] = [];
  let isLooping = false;
  let isAsking = false;
  let askedAt = -Infinity;
  let names: { found: Awaited<ReturnType<typeof projectNames>>; at: number } | undefined;

  function sendTo(listener: Listener, text: string) {
    try {
      listener.enqueue(encoder.encode(text));
    } catch {
      listeners.delete(listener); // it has just gone
    }
  }
  const sendAll = (text: string) => listeners.forEach((listener) => sendTo(listener, text));

  async function read() {
    const refreshed = async () => (names = { found: await projectNames(), at: performance.now() });
    const { found } = names && performance.now() - names.at < NAMES_MS ? names : await refreshed();
    const shown = await all(found);
    // A thread without an id is in a project that is new here.
    return shown.threads.every((t) => t.projectId) ? shown : all((await refreshed()).found);
  }

  async function look() {
    const { threads, damaged } = await read();
    const before = known;
    known = new Map(threads.map((t) => [t.name, t]));
    if (!before) return sendAll(everything(known));
    for (const [name, thread] of known)
      if (!Bun.deepEquals(thread, before.get(name))) sendAll(written("thread", thread));
    for (const [name, thread] of before) {
      if (known.has(name)) continue;
      // A file that is being replaced can't be read for a moment. Only the second time in a row it counts as damaged.
      if (damaged.includes(name) && !damagedBefore.includes(name)) known.set(name, thread);
      else sendAll(written("removed", { name }));
    }
    damagedBefore = damaged;
  }

  /** Asks about each pull request that can still change. The answers are saved, so the next look finds them. */
  async function ask() {
    if (!known || isAsking || performance.now() - askedAt < ASK_MS) return;
    isAsking = true;
    askedAt = performance.now();
    const due = [...known.values()]
      .filter((t) => (t.status === "done" || t.status === "stuck") && t.prUrl && t.pullRequest !== "merged")
      .values();
    const askInTurn = async () => {
      for (const { name } of due) {
        if (!listeners.size) return;
        await askGitHub(name).catch((e: unknown) => tell(`[${name}] Its pull request`, e));
      }
    };
    await Promise.all([askInTurn(), askInTurn(), askInTurn(), askInTurn()]); // each takes the next one from `due`
    isAsking = false;
  }

  async function loop() {
    if (isLooping) return;
    isLooping = true;
    const beat = setInterval(() => sendAll(": still here\n\n"), BEAT_MS);
    while (listeners.size) {
      try {
        onLook();
        await look();
      } catch (e) {
        tell("Live updates", e);
      }
      void ask();
      await Bun.sleep(LOOK_MS);
    }
    clearInterval(beat);
    known = undefined;
    isLooping = false;
  }

  function listen(request: Request): Response {
    let leave = () => {};
    const body = new ReadableStream<Uint8Array>({
      start(listener) {
        leave = () => void listeners.delete(listener);
        listeners.add(listener);
        if (known) sendTo(listener, everything(known));
        askedAt = -Infinity;
        void loop();
      },
      cancel: () => leave(),
    });
    request.signal.addEventListener("abort", () => leave());
    return new Response(body, { headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
  }

  return { listen, stop: () => listeners.clear() };
}
