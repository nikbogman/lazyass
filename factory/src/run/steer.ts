// Steering a live feature: the user's messages, and questions to the user.
import { rmSync, writeFileSync } from "node:fs";

import { produce } from "../agents/agents.ts";
import { stateFile } from "../agents/files.ts";
import { blocks, contextPart, requestPart } from "../agents/prompt.ts";
import { AGENTS, changedRecipe } from "../agents/roles.ts";
import { askedApart, fresh, save, type State, type Status, update } from "../state.ts";
import { block, Halt, pauseIfAsked, Redirect, undoUpdate } from "./end.ts";
import { mailLock, messageText, pauseFile, pending } from "./mail.ts";
import { dropText } from "./pull-request.ts";

// Set while the Dispatcher reads a message, and left set if that ends the feature: don't start on messages again.
let handling = false;

async function handle(s: State, id: string) {
  const words = messageText(s.name, id);
  const forced = changedRecipe(s);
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
  const out = await produce(s, AGENTS.dispatcherReply, prompt);
  handling = false;
  const reply = "answer" in out ? out.answer : "question" in out ? out.question : out.ack;
  // A change, or the end: an update from main goes first, before the message counts as handled.
  if ("ack" in out) await undoUpdate(s);
  // An answer leaves the question open, and so does the same question again.
  const isOver = "ack" in out || ("question" in out && out.question !== s.question);
  const question = isOver ? askedApart(s) : undefined;
  (s.messages ??= []).push({ id, words, reply, question });
  if ("question" in out) s.question = out.question;
  if ("answer" in out || "question" in out) return save(s);
  s.updateFailed = undefined;
  s.onlyUpdate = undefined;
  if ("stop" in out) block(s, `${out.stop}\nTo go on, start a new feature.`);
  // A change of direction: what is left is built again, with fresh attempts and review rounds.
  const { recipe } = out;
  writeFileSync(stateFile(s, "spec.md"), out.spec);
  dropText(s.name);
  update(s, {
    spec: out.spec,
    why: out.why,
    recipe,
    replan: !!s.plan,
    phase: recipe === "feature" ? "plan" : "setup",
    question: undefined,
    specProblem: undefined,
    blocked: undefined,
    ...fresh,
    green: false,
    app: undefined,
    fixed: s.reviews.length,
    task: s.plan ? s.task : 0,
    roundsFrom: s.reviews.length,
  });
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

/** Saves how the run ends, but only once no message is left to handle. `end` is asked then: a message can change it. */
export async function finish(s: State, end: () => Status) {
  for (;;) {
    const mail = mailLock(s.name);
    try {
      if (handling || !pending(s).length) {
        update(s, end());
        rmSync(pauseFile(s.name), { force: true });
        return;
      }
    } finally {
      mail.close();
    }
    await inbox(s);
    if (s.question && end().status !== "waiting") await ask(s, s.question);
  }
}

/** How it ends once its pull request is up to date: as done, or as stuck with a draft. */
export const finishPublished = (s: State, prUrl: string) =>
  finish(s, () => (s.blocked ? { status: "stuck", reason: s.blocked } : { status: "done", prUrl }));

export async function ask(s: State, question: string): Promise<never> {
  s.question = question;
  await finish(s, () => ({ status: "waiting", question: s.question ?? question }));
  throw new Halt();
}
