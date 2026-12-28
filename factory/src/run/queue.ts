// Which features may run. A run holds a place; the others wait, first come, first served.
//
// "queue.db" is a lock for all features, held only for a moment: every decision about a place, and the state write
// that follows from it, happens under it. Lock order: mail lock, feature lock, queue lock.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { alive, home, load, lockFile, type State, update } from "../state.ts";

/** How many features run at a time, under one LAZYASS_HOME. A guess, not measured against usage limits. */
export const PLACES = 3;

type Queued = Extract<State, { status: "queued" }>;

function locked<T>(decide: () => T): T {
  const held = lockFile(join(home(), "queue.db"), 30_000);
  if (!held) throw new Error("The queue is busy. Try again.");
  try {
    return decide();
  } finally {
    held.close();
  }
}

/** The other features: how many hold a place, and which are queued. */
function others(name: string) {
  const dir = join(home(), "features");
  const all = (existsSync(dir) ? readdirSync(dir) : []).flatMap((n) => {
    if (n === name) return [];
    try {
      return load(n) ?? [];
    } catch {
      return []; // damaged: `status` says so
    }
  });
  return {
    live: all.filter((s) => s.status === "running" && alive(s)).length,
    queued: all.filter((s): s is Queued => s.status === "queued"),
  };
}

function enqueue(s: State, queued: Queued[]) {
  const queuedAt = Math.max(Date.now(), ...queued.map((q) => q.queuedAt + 1)); // strict, even if the clock moves
  update(s, { status: "queued", queuedAt, pid: undefined, spawnedAt: Date.now() });
}

/** For a command: takes a place or joins the queue, and saves it. Either way the run has to be launched. */
export function takePlace(s: State): "running" | "queued" {
  return locked(() => {
    const { live, queued } = others(s.name);
    if (live + queued.length >= PLACES) {
      enqueue(s, queued);
      return "queued";
    }
    update(s, { status: "running", pid: undefined, spawnedAt: Date.now() });
    return "running";
  });
}

/** Whether a queued feature's turn has come. Those without a process don't hold up the ones behind them. */
function isNext(s: Queued, { live, queued }: ReturnType<typeof others>) {
  return live + queued.filter((q) => q.queuedAt < s.queuedAt && alive(q)).length < PLACES;
}

/** A look without the lock, to see whether it is worth asking. */
export const seemsFree = (s: Queued) => isNext(s, others(s.name));

/** For the run process, with the feature's lock: takes the place, or leaves the feature queued. */
export function enter(s: State): boolean {
  return locked(() => {
    const rest = others(s.name);
    if (s.status === "queued") {
      if (!isNext(s, rest)) return false;
    } else {
      // A command gave it a place, but it may have come up so late that the place is gone.
      const given = s.status === "running" && s.pid === undefined;
      if (rest.live + (given ? 0 : rest.queued.length) >= PLACES) {
        enqueue(s, rest.queued);
        return false;
      }
    }
    update(s, { status: "running", pid: process.pid });
    return true;
  });
}
