// The locks, and whether a feature's process is up.
import { Database } from "bun:sqlite";
import { join } from "node:path";

import { featureDir } from "./paths.ts";
import type { State } from "./state.ts";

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

/** Whether a process reads the messages of a paused feature. */
export const isReaderUp = (name: string) => isLocked(name, "reader.db");

/** Whether its process is up: the run, or for a queued one the process that waits for a place. */
export const isUp = (s: State) => isLocked(s.name, s.status === "queued" ? "waiter.db" : "lock.db");

/** Whether the feature has its process, or will in a moment. */
export const alive = (s: State) => isUp(s) || (s.pid === undefined && Date.now() - s.spawnedAt < 30_000); // not locked yet: still starting
