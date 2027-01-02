// A feature as the API shows it: a chosen view, built field by field. The state also holds the output of failed
// commands and paths of this machine, so nothing of it is passed on whole.
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { allowed, handoverFailed, isStopped } from "../actions/allowed.ts";
import type { Project } from "../actions/projects.ts";
import { isReading } from "../actions/shared.ts";
import type { Details } from "../actions/status.ts";
import { parseQuestion, sectionsOf } from "../agents/parse.ts";
import { listFindings } from "../agents/prompt.ts";
import { hasCode } from "../errors.ts";
import { featureDir, screenshotDir, worktreeDir } from "../paths.ts";
import { knownReason, reasonOf } from "../reason.ts";
import {
  askedApart,
  askedInReplyTo,
  hasEnded,
  lastReview,
  LEFT_OUT,
  load,
  type State,
  withoutDraft,
} from "../state.ts";
import { step } from "../step.ts";
import { pullRequestOf } from "./pull-requests.ts";
import type { Question, Thread } from "./types.ts";

/** The agent of each phase that has one. */
const AGENT_OF: Partial<Record<State["phase"], string>> = {
  dispatch: "dispatcher",
  plan: "planner",
  cause: "explorer",
  removals: "explorer",
  build: "builder",
  review: "reviewer",
  verify: "verifier",
};

/** The items of a Markdown list. Text that is no list is one item, and "None" is no item. */
function items(text = ""): string[] {
  return text
    .split(/^[-*] /m)
    .map((item) => item.trim())
    .filter((item) => item && !/^none\.?$/i.test(item));
}

/** Why it is stuck, and where it stands. */
function stuckness(s: State, lastStep: string | undefined): { reason?: string; notes: string[] } {
  if (s.status !== "stuck") return { notes: [] };
  const current = s.reviews.length > (s.roundsFrom ?? 0); // else they are from before a change of direction
  const notes = current ? lastReview(s).flatMap((f) => (f.blocking ? `${f.id}: ${f.title}` : [])) : [];
  // Stuck work whose draft could not be made either has both reasons, one after the other.
  const isBoth = s.blocked && handoverFailed(s) && s.reason.startsWith(`${s.blocked}\n`);
  if (isBoth)
    notes.push(knownReason(s.reason.slice(s.blocked!.length + 1)) ?? "Its draft pull request could not be made.");
  // The other documents say what to build, and the findings of a review say nothing about any other reason.
  const isReview = current && /^(Still blocking after|The same finding was blocking)/.test(s.reason);
  const more = isReview ? "review" : isBoth ? "notes" : undefined;
  const { why, line } = withoutDraft(s.reason);
  if (line) notes.push(line);
  return { reason: reasonOf({ ...s, reason: why }, { lastStep, more }), notes };
}

/** An older version may have left one that was answered, so of those a cancelled thread shows none. */
function questionOf(s: State, isBeingAnswered: boolean): Question | undefined {
  // A running or paused one has it while it can be answered, unless an answer is on its way. A woken one is about to wait.
  const canAnswer = s.status === "running" || s.status === "paused";
  const whileRunning = canAnswer && !s.ended && !isBeingAnswered ? s.question : undefined;
  const open = s.status === "waiting" ? s.question : whileRunning;
  if (open !== undefined) return { ...parseQuestion(open), message: askedInReplyTo(s) };
  const left = s.status === "cancelled" && s.askedBy !== undefined && !isBeingAnswered ? askedApart(s) : undefined;
  return left === undefined ? undefined : { text: left, options: [] };
}

/** A Builder that found a quick too big says why in its own words, and it has seen what the checks print. */
const withoutBuilder = (s: State, text: string | undefined) =>
  s.movedUp ? text?.replaceAll(`moved up from quick: ${s.movedUp}`, "moved up from quick") : text;

/** The accepted copies in the state, by file name. The files in the worktree can be changed by any agent. */
export function documentsOf(s: State): Map<string, string> {
  const findings = s.reviews.map((r, i) => `## Round ${i + 1}\n\n${listFindings(r) || "No findings"}`).join("\n\n");
  const all: [string, string | undefined][] = [
    ["spec.md", withoutBuilder(s, s.spec)],
    ["plan.md", s.plan?.text],
    ["cause.md", s.cause?.text],
    ["removals.md", s.removals?.text],
    ["findings.md", findings],
  ];
  return new Map(all.flatMap(([file, text]) => (text ? [[file, text]] : [])));
}

export function screenshotsOf(name: string): string[] {
  try {
    return readdirSync(screenshotDir(name), { withFileTypes: true })
      .filter((f) => f.isFile() && f.name.endsWith(".png"))
      .map((f) => f.name)
      .sort();
  } catch (e) {
    if (hasCode(e, "ENOENT")) return [];
    throw e;
  }
}

export function threadOf({ state, overlaps, pending, runs, live }: Details, project: Project): Thread {
  // Its run may have ended well since this was read. What a run that is gone has saved is final.
  const s = isStopped(state) ? (load(state.name) ?? state) : state;
  const stopped = isStopped(s);
  const limitUntil = s.status === "running" && !stopped ? s.limitUntil : undefined;
  const sections = sectionsOf(s);
  const isBeingRead = (pending.length && isReading(s)) || undefined;
  // The message that finished work was woken up with, until it has its reply. After a question back it has that already.
  const reading = s.ended?.status === "done" && !s.question ? pending[0]?.id : undefined;
  // The message below what was tried last, while that is no longer the newest work.
  const shownWith =
    s.app?.before ??
    (s.ended?.status === "done" ? (reading ?? s.messages?.findLast((m) => m.goal !== undefined)?.id) : undefined);
  const onGitHub = pullRequestOf(s);
  const isOver = hasEnded(s) && (onGitHub.pullRequest === "merged" || onGitHub.pullRequest === "closed");
  return {
    name: s.name,
    title: s.title ?? s.name,
    project: project.name,
    projectId: project.id,
    request: s.request,
    status: stopped ? "stopped" : s.status,
    isComplete: s.status === "done" && !s.blocked,
    step: step(s),
    live: stopped ? undefined : live,
    agent: s.status === "running" && !stopped && !limitUntil ? (s.ended ? "dispatcher" : AGENT_OF[s.phase]) : undefined,
    actions: allowed(s).filter((action) => action !== "message" || !isOver),
    question: questionOf(s, pending.length > 0),
    ...stuckness(s, runs.at(-1)?.step),
    goal: sections["Goal"],
    tried: s.app && "report" in s.app ? items(s.app.report.tried) : [],
    assumptions: items(sections["Assumptions"]),
    limitUntil,
    readsAt: ((s.status === "running" && !stopped) || isBeingRead) && pending.length ? s.readsAt : undefined,
    isBeingRead,
    unread: pending.length ? s.unread : undefined,
    recipe: s.recipe ?? s.forced,
    why: withoutBuilder(s, s.why),
    from: s.from,
    tasks: s.plan?.tasks.map((title, i) => ({ title, done: i < s.task })) ?? [],
    messages: [
      ...(s.messages ?? []).map(({ id, words, reply, question, goal }) => ({
        id,
        text: words,
        reply,
        question,
        result: goal === undefined ? undefined : { goal: goal || undefined, isLatest: id === shownWith },
      })),
      // The first one is being read as the answer. While the thread still waits, `question` below has it.
      ...pending.map(({ id, words }, i) => ({
        id,
        text: words,
        question: i === 0 && s.status !== "waiting" ? askedApart(s) : undefined,
        result: id === reading ? { goal: sections["Goal"], isLatest: id === shownWith } : undefined,
      })),
    ],
    overlaps: overlaps.map(({ other, files }) => ({ thread: other.name, files })),
    documents: [...documentsOf(s).keys()],
    screenshots: screenshotsOf(s.name),
    runs: runs.map((r) => ({ agent: r.agent, step: r.step, model: r.model, ms: r.ms, costUsd: r.cost, ok: r.ok })),
    prUrl: s.prUrl || undefined, // the first version saved an empty one
    ...onGitHub,
    isLeftOut: (s.status === "stuck" && LEFT_OUT.test(s.reason)) || undefined,
    isNoDraft: (s.status === "stuck" && !!withoutDraft(s.reason).line) || undefined,
    hasCopy: existsSync(worktreeDir(s.name)),
    updatedAt: Math.round(statSync(join(featureDir(s.name), "state.json")).mtimeMs),
  };
}
