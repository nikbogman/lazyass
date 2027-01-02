// `lazyass status`.
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";

import type { Overlap } from "../actions/overlap.ts";
import { existing, isReading, revive } from "../actions/shared.ts";
import { type Details, statusOf, statusOfAll } from "../actions/status.ts";
import { parseQuestion } from "../agents/parse.ts";
import { branchOf } from "../branch.ts";
import { alive } from "../lock.ts";
import { hasScreenshots, logPath, screenshotDir, worktreeDir } from "../paths.ts";
import { pauseFile, pending } from "../run/mail.ts";
import type { State } from "../state.ts";
import { step } from "../step.ts";
import { queuedText, reviveApart } from "./shared.ts";
import { duration, usage } from "./usage.ts";

export function summary(s: State): string {
  if (s.status === "done") return `[${s.name}] done: ${s.prUrl}`;
  if (s.status === "stuck") return `[${s.name}] stuck: ${s.reason.split("\n")[0]}`;
  if (s.status === "cancelled") return `[${s.name}] cancelled`;
  if (s.status === "waiting")
    return `[${s.name}] waiting for an answer: ${parseQuestion(s.question).text.replace(/\s+/g, " ")}`;
  const asks =
    s.question === undefined ? "" : `; has a question: ${parseQuestion(s.question).text.replace(/\s+/g, " ")}`;
  if (s.status === "paused") return `[${s.name}] paused by you, at: ${step(s)}${asks}`;
  if (s.status === "queued") return `[${s.name}] queued: ${queuedText()}`;
  if (!alive(s)) return `[${s.name}] dead: the run stopped unexpectedly. Continue with: lazyass resume ${s.name}`;
  if (s.limitUntil)
    return `[${s.name}] waiting for a usage limit, trying again ${new Date(s.limitUntil).toLocaleString()}: ${step(s)}`;
  if (existsSync(pauseFile(s.name))) return `[${s.name}] pausing after this task: ${step(s)}${asks}`;
  return `[${s.name}] running: ${step(s)}${asks}`;
}

/** The warning about one other feature. The one to leave paused is one that already is. */
function warning(s: State, { other, files }: Overlap): string {
  const paused = [other, s].find((f) => f.status === "paused");
  const advice = paused
    ? `leave ${paused.name} paused until the other is merged.`
    : `pause one until the other is merged, with: lazyass pause ${other.name}`;
  return `Overlap: [${other.name}] also touches ${files.join(", ")}. Run one after the other: ${advice}`;
}

/** A question that can be answered while the work goes on: no answer to it is on its way. */
const isOpen = (s: State, pending: number) =>
  // A woken one has nothing else to do, so it is about to wait for the answer.
  (s.status === "running" || s.status === "paused") && !s.ended && s.question !== undefined && !pending;

/** Why a message is not read at once, if it isn't. */
function held(s: State) {
  if (s.unread)
    return s.status === "cancelled"
      ? "It was not read: the thread was cancelled."
      : "It could not be read: the Dispatcher failed. It is read when the thread goes on.";
  if (s.status !== "running" && !isReading(s)) return;
  if (s.readsAt) return `It is read once the usage limit allows, ${new Date(s.readsAt).toLocaleString()}.`;
  if (!s.ended && s.phase === "dispatch") return "It is read once the first spec is written.";
}

const details = ({ state: s, overlaps: others, pending, runs, live }: Details) =>
  [
    // Its answers are lines of their own.
    s.status === "waiting" && s.question.includes("\n")
      ? `[${s.name}] waiting for an answer: ${s.question}\n`
      : summary(s),
    isOpen(s, pending.length) && s.question?.includes("\n") && `\n${s.question}\n`,
    live && `Now: ${live.text} (${duration(Date.now() - live.since)})`,
    ...others.map((o) => warning(s, o)),
    s.status === "stuck" && s.reason,
    ...pending.map((m) => `Message not handled yet: ${m.words}`),
    pending.length > 0 && held(s),
    s.why && `Recipe: ${s.why}`,
    s.config.level && `Level: ${s.config.level}`,
    s.from && `Builds on: ${s.from}`,
    s.prUrl && `Pull request: ${s.prUrl}`,
    s.status === "done" &&
      s.mapDrift &&
      `Map: ${s.mapDrift} screen${s.mapDrift > 1 ? "s" : ""} changed since the map last described ${s.mapDrift > 1 ? "them" : "it"}. After merging, see which: lazyass map --project "${s.project}"`,
    usage(runs),
    `Project: ${s.project}`,
    (s.status !== "done" || existsSync(worktreeDir(s.name))) && `Branch: ${branchOf(s.name)}`, // `clean` removes both
    existsSync(worktreeDir(s.name)) && `Worktree: ${worktreeDir(s.name)}`,
    hasScreenshots(s.name) && `Screenshots: ${screenshotDir(s.name)}`,
    `Log: ${logPath(s.name)}`,
  ]
    .filter(Boolean)
    .join("\n");

/** What agents wrote may not move the cursor or colour the terminal. */
const plain = (text: string) => text.replace(/\r\n?/g, "\n").replace(/[^\P{Cc}\n]/gu, " ");

export async function status(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { wait: { type: "boolean" } } });
  const [name] = positionals;
  if (!values.wait) revive();
  if (name) {
    let s = existing(name);
    // A question ends the wait too: it can be answered now.
    const isAsked = () => isOpen(s, pending(s).length);
    while (values.wait && (s.status === "queued" || (s.status === "running" && alive(s) && !isAsked()))) {
      if (s.status === "queued" && !alive(s)) await reviveApart(name);
      await Bun.sleep(500);
      s = existing(name);
    }
    // Reads the state again: the run may have finished between reading it and probing the lock.
    return console.log(plain(details(await statusOf({ name }))));
  }
  if (values.wait) throw new Error("--wait needs a feature name.");
  const lines = (await statusOfAll()).map((f) => {
    if (f.kind === "damaged") return `[${f.name}] can't be read: ${f.file}`;
    const others = f.overlaps.map((o) => o.other.name);
    return summary(f.state) + (others.length ? ` (overlaps with ${others.join(", ")})` : "");
  });
  console.log(plain(lines.join("\n")) || "No features yet.");
}
