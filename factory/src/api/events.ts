// `GET /v1/events`: every thread first, then each one that changed, whoever changed it. The state files are the only
// source, so they are looked at again and again, once for all listeners. Without a listener nothing is done at all.
import { overlaps } from "../actions/overlap.ts";
import { projectNames } from "../actions/projects.ts";
import type { State } from "../state.ts";
import { jsonOf } from "./answer.ts";
import { askGitHub } from "./pull-requests.ts";
import { all, tell } from "./read.ts";
import type { LiveEvents, Thread } from "./types.ts";

const LOOK_MS = 1000;
const BEAT_MS = 15_000;
const ASK_MS = 5 * 60_000;
/** How long what git said counts, if nothing tells earlier that it may have changed. */
const GIT_MS = 60_000;
/** What may wait for a listener on top of its first picture. One that is further behind has most likely stopped. */
const MAX_BEHIND = 4 * 1024 * 1024;

const encoder = new TextEncoder();
const written = <K extends keyof LiveEvents>(event: K, data: LiveEvents[K]) =>
  encoder.encode(`event: ${event}\ndata: ${jsonOf(data)}\n\n`);
const BEAT = encoder.encode(": still here\n\n");

/** The live updates of one server. `onLook` runs before each look at the files. */
export function liveUpdates(onLook: () => void) {
  type Listener = ReadableStreamDefaultController<Uint8Array>;
  /** Each with how many bytes may wait for it. */
  const listeners = new Map<Listener, number>();
  /** What every listener has by now. Missing until the first look is done. */
  let known: Map<string, Thread> | undefined;
  let damagedBefore: string[] = [];
  let isLooping = false;
  let isAsking = false;
  let askedAt = -Infinity;
  /** By thread, the last change to it that GitHub was asked after. A change goes into the same pull request. */
  const askedAbout = new Map<string, number>();
  // Starting git is slow on Windows, so a look without a change starts none.
  let names: { found: Awaited<ReturnType<typeof projectNames>>; at: number } | undefined;
  let shared: { found: Awaited<ReturnType<typeof overlaps>>; at: number; states: State[] } | undefined;

  function sendTo(listener: Listener, bytes: Uint8Array) {
    const isBehind = -(listener.desiredSize ?? 0) > (listeners.get(listener) ?? 0);
    if (isBehind) listeners.delete(listener);
    try {
      // Unlike `close`, this drops what waits. The page connects again and gets everything.
      if (isBehind) listener.error();
      else listener.enqueue(bytes);
    } catch {
      listeners.delete(listener); // it has just gone
    }
  }
  const sendAll = (bytes: Uint8Array) => [...listeners.keys()].forEach((listener) => sendTo(listener, bytes));

  function sendEverything(threads: Map<string, Thread>, to: Listener[]) {
    const bytes = written("threads", { threads: [...threads.values()] });
    for (const listener of to) {
      listeners.set(listener, bytes.byteLength + MAX_BEHIND);
      sendTo(listener, bytes);
    }
  }

  /** A change to what the threads touch comes with a change to a state, or is seen a little later. */
  async function findOverlaps(states: State[]) {
    const isSame = shared && performance.now() - shared.at < GIT_MS && Bun.deepEquals(states, shared.states);
    if (!shared || !isSame) shared = { found: await overlaps(states), at: performance.now(), states };
    return shared.found;
  }

  async function read() {
    const refreshed = async () => (names = { found: await projectNames(), at: performance.now() });
    const { found } = names && performance.now() - names.at < GIT_MS ? names : await refreshed();
    const shown = await all({ names: found, findOverlaps });
    // A thread without an id is in a project that is new here.
    return shown.threads.every((t) => t.projectId) ? shown : all({ names: (await refreshed()).found, findOverlaps });
  }

  async function look() {
    const { threads, damaged } = await read();
    const before = known;
    known = new Map(threads.map((t) => [t.name, t]));
    if (!before) return sendEverything(known, [...listeners.keys()]);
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

  /**
   * Asks about each pull request that can still change, and at once about one that is new. The answers are saved, so the
   * next look finds them.
   */
  async function ask() {
    if (!known || isAsking) return;
    const isTime = performance.now() - askedAt >= ASK_MS;
    const due = [...known.values()].filter(
      ({ name, status, prUrl, mergedAt, updatedAt }) =>
        (status === "done" || status === "stuck") &&
        prUrl &&
        !mergedAt &&
        (isTime || askedAbout.get(name) !== updatedAt),
    );
    if (isTime) askedAt = performance.now();
    if (!due.length) return;
    isAsking = true;
    for (const { name, updatedAt } of due) askedAbout.set(name, updatedAt);
    const queue = due.values();
    const askInTurn = async () => {
      for (const { name } of queue) {
        if (!listeners.size) return;
        await askGitHub(name).catch((e: unknown) => tell(`[${name}] Its pull request`, e));
      }
    };
    await Promise.all([askInTurn(), askInTurn(), askInTurn(), askInTurn()]); // each takes the next one from `queue`
    isAsking = false;
  }

  async function loop() {
    if (isLooping) return;
    isLooping = true;
    const beat = setInterval(() => sendAll(BEAT), BEAT_MS);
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
    const source: UnderlyingDefaultSource<Uint8Array> = {
      start(listener) {
        leave = () => void listeners.delete(listener);
        listeners.set(listener, MAX_BEHIND);
        if (known) sendEverything(known, [listener]);
        askedAt = -Infinity;
        void loop();
      },
      cancel: () => leave(),
    };
    // Counted in bytes, `desiredSize` is what waits, below zero.
    const body = new ReadableStream(source, new ByteLengthQueuingStrategy({ highWaterMark: 0 }));
    request.signal.addEventListener("abort", () => leave());
    return new Response(body, { headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
  }

  return { listen, stop: () => listeners.clear() };
}
