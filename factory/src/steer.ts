// Steering a live feature: messages, pauses, questions and usage limits.
//
// The run owns state.json. The other commands leave files next to it: one per message, and a pause marker.
// "mail.db" is a second lock, held only for a moment: a command holds it while it looks at the status and
// leaves its file, the run while it checks for files and ends. So nothing arrives unseen.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { produce, stateFile, writerOf } from "./agents.ts";
import { block } from "./handover.ts";
import { parseReply } from "./parse.ts";
import { featureDir, lock, save, type State } from "./state.ts";

/** The run ends here: paused, waiting or blocked. The state is saved. */
export class Halt extends Error {}
/** The direction changed: take the recipe from the top. */
export class Redirect extends Error {}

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

/** For every agent that is shown the request. */
export const said = (s: State) =>
  s.messages?.length
    ? `## The user's later messages (their exact words, oldest first; where they differ from the request, the later one wins)\n${s.messages.map((m, i) => `### Message ${i + 1}\n${m.words}`).join("\n\n")}`
    : undefined;

function pauseIfAsked(s: State) {
  const mail = mailLock(s.name);
  try {
    if (!existsSync(pauseFile(s.name))) return;
    Object.assign(s, { status: "paused", limitUntil: undefined });
    save(s);
    rmSync(pauseFile(s.name), { force: true });
  } finally {
    mail.close();
  }
  throw new Halt();
}

// Set while the Dispatcher reads a message: if that ends the feature, don't start on messages again.
let handling = false;

async function handle(s: State, id: string) {
  const words = messageText(s.name, id);
  // Once a bug's cause is known there may be a test and a fix, which only a plan can take in a new direction.
  const forced = s.recipe === "feature" || s.cause ? "feature" : s.forced;
  const tasks = s.plan?.tasks.map((t, i) => `${i + 1}. ${t} (${i < s.task ? "done" : "not done"})`).join("\n");
  const prompt = [
    "## A message from the user\nHandle it as your instructions for messages say, and write `.lazyass/reply.md`.",
    `## Request (the user's exact words)\n${s.request}`,
    s.context && `## Context from the chat (not the user's words)\n${s.context}`,
    s.messages?.length &&
      `## Earlier messages and your replies\n${s.messages.map((m, i) => `### Message ${i + 1}\n${m.words}\n### Reply ${i + 1}\n${m.reply}`).join("\n\n")}`,
    s.spec ? `## Current spec\n${s.spec}` : "## Current spec\nNone yet.",
    s.plan &&
      `## Current plan\n${s.plan.text}\n\n## Progress\n${tasks}${s.reviews.length ? `\nReview rounds so far: ${s.reviews.length}.` : ""}`,
    s.question && `## Your open question to the user\n${s.question}`,
    forced && `## Chosen recipe\nA changed spec uses \`${forced}\`.`,
    `## The new message (the user's exact words)\n${words}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  s.rejected = undefined;
  handling = true;
  const out = await produce(
    s,
    "dispatcher",
    "reply.md",
    (text) => parseReply(text, s.request, forced),
    prompt,
    writerOf(s, "reply.md"),
  );
  handling = false;
  if (!out) throw new Halt();

  const reply = "answer" in out ? out.answer : "question" in out ? out.question : out.ack;
  (s.messages ??= []).push({ id, words, reply });
  if ("question" in out) s.question = out.question;
  if ("answer" in out || "question" in out) return save(s);
  if ("stop" in out) {
    block(s, `${out.stop}\nTo go on, start a new feature.`);
    throw new Halt();
  }
  // A change of direction: what is left is built again, with fresh attempts and review rounds.
  const { recipe } = out;
  Object.assign(s, {
    spec: out.spec,
    why: out.why,
    recipe,
    replan: !!s.plan,
    phase: recipe === "feature" ? "plan" : "setup",
    question: undefined,
    specProblem: undefined,
    blocked: undefined,
    lastFailure: undefined,
    attempts: 0,
    green: false,
    app: undefined,
    fixed: s.reviews.length,
    task: s.plan ? s.task : 0,
    roundsFrom: s.reviews.length,
  });
  writeFileSync(stateFile(s, "spec.md"), out.spec);
  for (const file of ["pr.md", "pr.md.title"]) rmSync(join(featureDir(s.name), file), { force: true });
  save(s);
  throw new Redirect();
}

async function inbox(s: State) {
  for (let id; !handling && (id = pending(s)[0]);) await handle(s, id);
}

/** Between two steps, never in the middle of an agent. */
export async function between(s: State) {
  if (handling) return;
  pauseIfAsked(s);
  await inbox(s);
  if (s.question) await ask(s, s.question);
}

/** Saves how the run ends, but only once no message is left to handle. */
export async function finish(s: State, end: Partial<State>) {
  for (;;) {
    const mail = mailLock(s.name);
    try {
      if (handling || !pending(s).length) {
        Object.assign(s, end);
        save(s);
        rmSync(pauseFile(s.name), { force: true });
        return;
      }
    } finally {
      mail.close();
    }
    await inbox(s);
    if (s.question && end.status !== "waiting") await ask(s, s.question);
  }
}

export async function ask(s: State, question: string): Promise<never> {
  s.question = question;
  await finish(s, { status: "waiting" });
  throw new Halt();
}

/** Sleeps in short steps, by the clock: a pause works at once and a laptop that slept carries on. */
export async function waitForLimit(s: State, until: number) {
  s.limitUntil = until;
  save(s);
  while (Date.now() < until) {
    pauseIfAsked(s);
    await Bun.sleep(200);
  }
  s.limitUntil = undefined;
  save(s);
}

export async function steered(steps: () => Promise<unknown>) {
  for (;;) {
    try {
      return await steps();
    } catch (e) {
      if (e instanceof Halt) return;
      if (!(e instanceof Redirect)) throw e;
    }
  }
}
