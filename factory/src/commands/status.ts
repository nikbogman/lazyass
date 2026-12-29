// `lazyass status`.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { existing, revive } from "../actions/shared.ts";
import { branchOf } from "../git.ts";
import { messageText, pauseFile, pending } from "../run/mail.ts";
import { alive, hasScreenshots, home, load, logPath, screenshotDir, type State, step, worktreeDir } from "../state.ts";
import { type Overlap, overlaps } from "./overlap.ts";
import { queuedText, reviveApart } from "./shared.ts";
import { usage } from "./usage.ts";

export function summary(s: State): string {
  if (s.status === "done") return `[${s.name}] done: ${s.prUrl}`;
  if (s.status === "stuck") return `[${s.name}] stuck: ${s.reason.split("\n")[0]}`;
  if (s.status === "cancelled") return `[${s.name}] cancelled`;
  if (s.status === "waiting") return `[${s.name}] waiting for an answer: ${s.question.replace(/\s+/g, " ")}`;
  if (s.status === "paused") return `[${s.name}] paused by you, at: ${step(s)}`;
  if (s.status === "queued") return `[${s.name}] queued: ${queuedText()}`;
  if (!alive(s)) return `[${s.name}] dead: the run stopped unexpectedly. Continue with: lazyass resume ${s.name}`;
  if (s.limitUntil)
    return `[${s.name}] waiting for a usage limit, trying again ${new Date(s.limitUntil).toLocaleString()}: ${step(s)}`;
  if (existsSync(pauseFile(s.name))) return `[${s.name}] pausing after this task: ${step(s)}`;
  return `[${s.name}] running: ${step(s)}`;
}

/** Every feature, by name. One whose state can't be read has none. */
function features(): { name: string; s?: State; damaged?: boolean }[] {
  const dir = join(home(), "features");
  return (existsSync(dir) ? readdirSync(dir).sort() : []).map((name) => {
    try {
      return { name, s: load(name) };
    } catch {
      return { name, damaged: true };
    }
  });
}

/** The warning about one other feature. The one to leave paused is one that already is. */
function warning(s: State, { other, files }: Overlap): string {
  const paused = [other, s].find((f) => f.status === "paused");
  const advice = paused
    ? `leave ${paused.name} paused until the other is merged.`
    : `pause one until the other is merged, with: lazyass pause ${other.name}`;
  return `Overlap: [${other.name}] also touches ${files.join(", ")}. Run one after the other: ${advice}`;
}

const details = (s: State, others: Overlap[]) =>
  [
    summary(s),
    ...others.map((o) => warning(s, o)),
    s.status === "stuck" && s.reason,
    ...pending(s).map((id) => `Message not handled yet: ${messageText(s.name, id)}`),
    s.why && `Recipe: ${s.why}`,
    s.config.level && `Level: ${s.config.level}`,
    s.from && `Builds on: ${s.from}`,
    s.prUrl && `Pull request: ${s.prUrl}`,
    s.status === "done" &&
      s.mapDrift &&
      `Map: ${s.mapDrift} screen${s.mapDrift > 1 ? "s" : ""} changed since the map last described ${s.mapDrift > 1 ? "them" : "it"}. After merging, see which: lazyass map --project "${s.project}"`,
    usage(s.name),
    `Project: ${s.project}`,
    (s.status !== "done" || existsSync(worktreeDir(s.name))) && `Branch: ${branchOf(s.name)}`, // `clean` removes both
    existsSync(worktreeDir(s.name)) && `Worktree: ${worktreeDir(s.name)}`,
    hasScreenshots(s.name) && `Screenshots: ${screenshotDir(s.name)}`,
    `Log: ${logPath(s.name)}`,
  ]
    .filter(Boolean)
    .join("\n");

export async function status(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { wait: { type: "boolean" } } });
  const [name] = positionals;
  if (!values.wait) revive();
  if (name) {
    let s = existing(name);
    while (values.wait && (s.status === "queued" || (s.status === "running" && alive(s)))) {
      if (s.status === "queued" && !alive(s)) await reviveApart(name);
      await Bun.sleep(500);
      s = existing(name);
    }
    // The run may have finished between reading the state and probing the lock.
    s = existing(name);
    const all = features().flatMap((f) => (f.s && f.name !== name ? [f.s] : []));
    const found = await overlaps([s, ...all.filter((o) => o.project === s.project)]);
    return console.log(details(s, found.get(s.name) ?? []));
  }
  if (values.wait) throw new Error("--wait needs a feature name.");
  const all = features();
  const found = await overlaps(all.flatMap((f) => f.s ?? []));
  const lines = all.flatMap(({ name: n, s, damaged }) => {
    if (damaged) return `[${n}] can't be read: ${join(home(), "features", n, "state.json")}`;
    if (!s) return [];
    const others = found.get(s.name)?.map((o) => o.other.name);
    return summary(s) + (others ? ` (overlaps with ${others.join(", ")})` : "");
  });
  console.log(lines.join("\n") || "No features yet.");
}
