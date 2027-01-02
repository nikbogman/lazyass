// Pausing a feature and continuing it.
import { rmSync, writeFileSync } from "node:fs";

import { alive } from "../lock.ts";
import { mailLock, pauseFile } from "../run/mail.ts";
import { places } from "../run/queue.ts";
import { type State, update } from "../state.ts";
import { canRestart, isLive, isPausing } from "./allowed.ts";
import { existing, relaunch, restart, revive, takeLock } from "./shared.ts";

export type Paused =
  | { kind: "paused" }
  /** After the current task. With `atLimit` the run sleeps for a usage limit, and pauses within moments. */
  | { kind: "pausing"; atLimit: boolean }
  | { kind: "already_paused" }
  | { kind: "already_pausing" }
  /** It waits for an answer, so nothing is running. */
  | { kind: "waiting" }
  | { kind: "not_running"; status: State["status"] };

export async function pause(o: { name: string; now: boolean }): Promise<Paused> {
  const { name } = existing(o.name);
  revive(name);
  const mail = mailLock(name);
  try {
    const s = existing(name);
    if (s.status === "paused") return { kind: "already_paused" };
    if (s.status === "waiting") return { kind: "waiting" };
    if (!isLive(s)) return { kind: "not_running", status: s.status };
    // A queued feature has no task to finish. If it has begun to run by now, `takeLock` stops it.
    if (o.now || s.status === "queued" || !alive(s)) {
      const held = await takeLock(name);
      try {
        const now = existing(name);
        if (!isLive(now)) return { kind: "not_running", status: now.status };
        update(now, { status: "paused" });
        rmSync(pauseFile(name), { force: true });
      } finally {
        held.close();
      }
      return { kind: "paused" };
    }
    if (isPausing(s)) return { kind: "already_pausing" };
    writeFileSync(pauseFile(name), "");
    return { kind: "pausing", atLimit: s.limitUntil !== undefined };
  } finally {
    mail.close();
  }
}

export type Resumed =
  | { kind: "resumed" }
  | { kind: "queued" }
  | { kind: "already_queued" }
  /** It had not paused yet, and now goes on. */
  | { kind: "pause_withdrawn" }
  /** It is not paused, but waits for an answer. */
  | { kind: "waiting" }
  | { kind: "not_paused"; status: State["status"] };

export async function resume(o: { name: string }): Promise<Resumed> {
  const { name } = existing(o.name);
  places(); // a wrong config.toml is refused before anything is changed
  revive();
  const mail = mailLock(name);
  try {
    if (!canRestart(existing(name))) relaunch(name); // else `restart` launches it, below
    const s = existing(name);
    if (s.status === "queued") return { kind: "already_queued" };
    // The run reads what the paused one's reader has not saved. The lock is kept: a reader that is just starting would
    // take it, and then wait for the mail lock while this waits for the reader.
    const held = s.status === "paused" ? await takeLock(name) : undefined;
    const ended = canRestart(s);
    if (ended) rmSync(pauseFile(name), { force: true }); // it was for the run that ended
    const got = ended || s.status === "paused" ? restart(name, s.status, undefined, held) : undefined;
    if (got) return { kind: got === "running" ? "resumed" : "queued" };
    if (isPausing(s)) {
      rmSync(pauseFile(name), { force: true });
      return { kind: "pause_withdrawn" };
    }
    if (s.status === "waiting") return { kind: "waiting" };
    return { kind: "not_paused", status: existing(name).status }; // it may have just ended
  } finally {
    mail.close();
  }
}
