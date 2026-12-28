// `lazyass pause` and `lazyass resume`.
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { mailLock, pauseFile } from "../run/mail.ts";
import { places } from "../run/queue.ts";
import { alive, update } from "../state.ts";
import { existing, handoverFailed, queuedText, restart, revive, takeLock } from "./shared.ts";

export async function pause(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { now: { type: "boolean" } } });
  const { name } = existing(positionals[0]);
  revive(name);
  const mail = mailLock(name);
  let atOnce: boolean;
  try {
    const s = existing(name);
    if (s.status === "paused") return console.log(`[${name}] is already paused. Continue with: lazyass resume ${name}`);
    if (s.status === "waiting")
      return console.log(
        `[${name}] is waiting for an answer, so nothing is running. Answer with: lazyass steer ${name} <words>`,
      );
    if (s.status !== "running" && s.status !== "queued")
      return console.log(`[${name}] is ${s.status}: nothing to pause.`);
    // A queued feature has no task to finish. If it has begun to run by now, `takeLock` stops it.
    if (values.now || s.status === "queued" || !alive(s)) {
      const held = await takeLock(name);
      try {
        const now = existing(name);
        if (now.status !== "running" && now.status !== "queued")
          return console.log(`[${name}] is ${now.status}: nothing to pause.`);
        update(now, { status: "paused" });
        rmSync(pauseFile(name), { force: true });
      } finally {
        held.close();
      }
      return console.log(`[${name}] paused. Continue with: lazyass resume ${name}`);
    }
    if (existsSync(pauseFile(name))) return console.log(`[${name}] is already pausing after this task.`);
    writeFileSync(pauseFile(name), "");
    atOnce = s.limitUntil !== undefined;
    if (!atOnce) console.log(`[${name}] pausing after this task.`);
  } finally {
    mail.close();
  }
  if (!atOnce) return;
  while (existing(name).status === "running" && alive(existing(name))) await Bun.sleep(100);
  console.log(`[${name}] paused. Continue with: lazyass resume ${name}`);
}

export function resume(args: string[]) {
  const { name } = existing(args[0]);
  places(); // a wrong config.toml is refused before anything is changed
  revive();
  const mail = mailLock(name);
  try {
    const s = existing(name);
    if (s.status === "queued") return console.log(`[${name}] is already queued: ${queuedText()}`);
    const ended = (s.status === "running" && !alive(s)) || handoverFailed(s);
    if (ended) rmSync(pauseFile(name), { force: true }); // it was for the run that ended
    const got = ended || s.status === "paused" ? restart(name, s.status) : undefined;
    if (got) return console.log(got === "running" ? `[${name}] resumed.` : `[${name}] queued: ${queuedText()}`);
    if (s.status === "running" && existsSync(pauseFile(name))) {
      rmSync(pauseFile(name), { force: true });
      return console.log(`[${name}] will not pause.`);
    }
    if (s.status === "waiting")
      return console.log(`[${name}] is not paused: it waits for an answer. Answer with: lazyass steer ${name} <words>`);
    console.log(`[${name}] is not paused: it is ${existing(name).status}.`); // it may have just ended
  } finally {
    mail.close();
  }
}
