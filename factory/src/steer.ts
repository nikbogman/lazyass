// Steering a live feature: the user's messages, and questions to the user.
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { produce, stateFile, writerOf } from "./agents.ts";
import { block, Halt, pauseIfAsked, Redirect } from "./end.ts";
import { mailLock, messageText, pauseFile, pending } from "./mail.ts";
import { parseReply } from "./parse.ts";
import { blocks, contextPart, requestPart } from "./prompt.ts";
import { featureDir, save, type State } from "./state.ts";

// Set while the Dispatcher reads a message, and left set if that ends the feature: don't start on messages again.
let handling = false;

async function handle(s: State, id: string) {
  const words = messageText(s.name, id);
  // Once a bug's cause is known there may be a test and a fix, which only a plan can take in a new direction.
  const forced = s.recipe === "feature" || s.cause ? "feature" : s.forced;
  const tasks = s.plan?.tasks.map((t, i) => `${i + 1}. ${t} (${i < s.task ? "done" : "not done"})`).join("\n");
  const prompt = blocks(
    "## A message from the user\nHandle it as your instructions for messages say, and write `.lazyass/reply.md`.",
    requestPart(s),
    contextPart(s),
    s.messages?.length &&
      `## Earlier messages and your replies\n${s.messages.map((m, i) => `### Message ${i + 1}\n${m.words}\n### Reply ${i + 1}\n${m.reply}`).join("\n\n")}`,
    s.spec ? `## Current spec\n${s.spec}` : "## Current spec\nNone yet.",
    s.plan &&
      `## Current plan\n${s.plan.text}\n\n## Progress\n${tasks}${s.reviews.length ? `\nReview rounds so far: ${s.reviews.length}.` : ""}`,
    s.question && `## Your open question to the user\n${s.question}`,
    forced && `## Chosen recipe\nA changed spec uses \`${forced}\`.`,
    `## The new message (the user's exact words)\n${words}`,
  );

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
  const reply = "answer" in out ? out.answer : "question" in out ? out.question : out.ack;
  (s.messages ??= []).push({ id, words, reply });
  if ("question" in out) s.question = out.question;
  if ("answer" in out || "question" in out) return save(s);
  if ("stop" in out) block(s, `${out.stop}\nTo go on, start a new feature.`);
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
