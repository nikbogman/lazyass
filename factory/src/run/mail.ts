// The files that other commands leave for a run: one per message, and a pause marker.
//
// The run owns state.json. "mail.db" is a second lock, held only for a moment: a command holds it while it looks
// at the status and leaves its file, the run while it checks for files and ends. So nothing arrives unseen.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { featureDir, lock, type State } from "../state.ts";

export function mailLock(name: string) {
  const held = lock(name, 30_000, "mail.db");
  if (!held) throw new Error(`[${name}] is busy. Try again.`);
  return held;
}

export const pauseFile = (name: string) => join(featureDir(name), "pause");
const mailDir = (name: string) => join(featureDir(name), "messages");

/** Call with the mail lock. Returns the message's id; ids sort by age. */
export function leave(name: string, words: string): string {
  const id = `${String(Date.now()).padStart(15, "0")}-${process.pid}`;
  mkdirSync(mailDir(name), { recursive: true });
  writeFileSync(join(mailDir(name), `${id}.tmp`), words);
  renameSync(join(mailDir(name), `${id}.tmp`), join(mailDir(name), id));
  return id;
}

/** Messages not handled yet. The files stay; state.json records what was handled, in the same write as its effect. */
export function pending(s: State): string[] {
  if (!existsSync(mailDir(s.name))) return [];
  const handled = new Set(s.messages?.map((m) => m.id));
  return readdirSync(mailDir(s.name))
    .filter((f) => !f.endsWith(".tmp") && !handled.has(f))
    .sort();
}

export const messageText = (name: string, id: string) => readFileSync(join(mailDir(name), id), "utf8");
