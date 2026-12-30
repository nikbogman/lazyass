// Steering a live feature: the user's messages, and questions to the user.
import { rmSync, writeFileSync } from "node:fs";

import { produce } from "../agents/agents.ts";
import { stateFile } from "../agents/files.ts";
import { sectionsOf, withRecipe } from "../agents/parse.ts";
import { blocks, contextPart, requestPart, titlePart } from "../agents/prompt.ts";
import { AGENTS, changedRecipe } from "../agents/roles.ts";
import { hasChanges, headOf } from "../branch.ts";
import {
  askedApart,
  dropQuestion,
  fresh,
  LEFT_OUT,
  MAYBE_READY,
  save,
  type State,
  type Status,
  update,
} from "../state.ts";
import { block, Blocked, Halt, pauseIfAsked, Redirect, undoUpdate } from "./end.ts";
import { mailLock, messageText, pauseFile, pending } from "./mail.ts";
import { dropText, markStuck } from "./pull-request.ts";

// Set while the Dispatcher reads a message, and left set if that ends the feature: don't start on messages again.
let handling = false;

/** How a finished or stuck feature stands. Only the first line of a reason: the rest may be what a check said. */
const standing = ({ ended }: State) =>
  ended &&
  `## How it stands\n${ended.status === "done" ? "The work is finished and its pull request is open." : `It is stuck: ${ended.reason.split("\n")[0]}`}\nA change goes on from there, on the same branch and in the same pull request.`;

async function handle(s: State, id: string) {
  const words = messageText(s.name, id);
  const forced = changedRecipe(s);
  const tasks = s.plan?.tasks.map((t, i) => `${i + 1}. ${t} (${i < s.task ? "done" : "not done"})`).join("\n");
  const prompt = blocks(
    "## A message from the user\nHandle it as your instructions for messages say, and write `.lazyass/reply.md`.",
    requestPart(s),
    contextPart(s),
    titlePart(s),
    standing(s),
    s.messages?.length &&
      `## Earlier messages and your replies\n${s.messages.map((m, i) => `### Message ${i + 1}\n${m.words}\n### Reply ${i + 1}\n${m.reply}`).join("\n\n")}`,
    s.spec ? `## Current spec\n${s.spec}` : "## Current spec\nNone yet.",
    s.plan &&
      `## Current plan\n${s.plan.text}\n\n## Progress\n${tasks}${s.reviews.length ? `\nReview rounds so far: ${s.reviews.length}.` : ""}`,
    s.question &&
      `## Your open question to the user\n${s.question}` +
        (s.ended
          ? "\n\nAn answer from you drops this question and the change it is about: use that when the user no longer wants the change. If they only ask what you mean, use a question again: explain, then ask."
          : ""),
    forced && `## Chosen recipe\nA changed spec uses \`${forced}\`.`,
    `## The new message (the user's exact words)\n${words}`,
  );

  s.rejected = undefined;
  handling = true;
  const { ended } = s;
  // An ended one stays as it is when its message can't be read, and when the change can't be made.
  let isUnread = false;
  const failed = (why: string) => {
    isUnread = true;
    return { answer: `I could not read this: ${why}. Nothing changed. Send it again.` };
  };
  const read = await produce(s, { ...AGENTS.dispatcherReply, ...(ended && { failed }) }, prompt);
  handling = false;
  const isRefused = ended && "stop" in read;
  const out = isRefused ? { answer: `Nothing changed. This is ${read.stop}` } : read;
  const reply = "answer" in out ? out.answer : "question" in out ? out.question : out.ack;
  // `onlyUpdate`: `lazyass update` was at work on a finished one.
  const wasDone = ended?.status === "done" || (!!s.onlyUpdate && !s.blocked);
  // A change, or the end: an update from main goes first, before the message counts as handled.
  if ("ack" in out) await undoUpdate(s);
  const question = "answer" in out ? undefined : askedApart(s); // an answer leaves the question open
  // With an open question the message before this one has it.
  const goal = wasDone && !("answer" in out) && !s.question ? (sectionsOf(s)["Goal"] ?? "") : undefined;
  // Except here: it ends as it had before.
  if (ended && "answer" in out && !isUnread) dropQuestion(s);
  (s.messages ??= []).push({ id, words, reply, question, goal });
  if ("question" in out) Object.assign(s, { question: out.question, askedBy: id });
  if ("answer" in out || "question" in out) return save(s);
  s.question = undefined;
  s.askedBy = undefined;
  s.updateFailed = undefined;
  s.onlyUpdate = undefined;
  if ("stop" in out) block(s, `${out.stop}\nTo go on, say what to do instead: lazyass steer ${s.name} <words>`);
  // A change of direction: what is left is built again, with fresh attempts and review rounds.
  let { recipe, why, spec } = out;
  if ((recipe === "bugfix" || recipe === "cleanup") && (await hasChanges(s))) {
    // These two begin on untouched code. Only a plan can go on from work that is there.
    recipe = "feature";
    why = `feature: goes on from earlier work (${out.why})`;
    spec = withRecipe(spec, why);
  }
  // What was tried for the finished work stays with it until the change is tried.
  const before = s.app?.before ?? (wasDone ? s.messages.findLast((m) => m.goal !== undefined)?.id : undefined);
  writeFileSync(stateFile(s, "spec.md"), spec);
  dropText(s.name);
  update(s, {
    ended: undefined,
    changedFrom: wasDone ? await headOf(s) : s.changedFrom,
    spec,
    title: out.title ?? s.title,
    why,
    recipe,
    replan: !!s.plan,
    phase: recipe === "feature" ? "plan" : "setup",
    specProblem: undefined,
    blocked: undefined,
    ...fresh,
    green: false,
    app: s.app && before ? { ...s.app, passed: false, before } : undefined,
    fixed: s.reviews.length,
    task: s.plan ? s.task : 0,
    roundsFrom: s.reviews.length,
  });
  throw new Redirect();
}

async function inbox(s: State) {
  for (let id; !handling && (id = pending(s)[0]);) await handle(s, id);
}

/** Handles the messages. An open question ends the run. */
export async function readMail(s: State) {
  if (handling) return;
  await inbox(s);
  if (s.question) await ask(s, s.question);
}

/** Between two steps, never in the middle of an agent. */
export async function between(s: State) {
  if (handling) return;
  pauseIfAsked(s);
  await readMail(s);
}

type End = Status & { phase?: State["phase"]; ended?: undefined };
/** Saves how the run ends, but only once no message is left to handle. `end` is asked then: a message can change it. */
export async function finish(s: State, end: () => End) {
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
export const finishPublished = (s: State, prUrl = "") =>
  finish(s, () => (s.blocked ? { status: "stuck", reason: s.blocked } : { status: "done", prUrl }));

export async function ask(s: State, question: string): Promise<never> {
  s.question = question;
  await finish(s, () => ({ status: "waiting", question: s.question ?? question }));
  throw new Halt();
}

/** Stuck with nothing pushed. A pull request from before is no longer ready: the change to it is not done. */
async function endBlocked(s: State, reason: string) {
  let all = reason;
  if (s.prUrl && !LEFT_OUT.test(reason))
    all = await markStuck(s, s.prUrl, reason).catch((e: unknown) => {
      console.error(e);
      return `${reason}\n${MAYBE_READY}`;
    });
  await finish(s, () => ({ status: "stuck", phase: "blocked", reason: all, ended: undefined }));
}

/** Runs the steps to their end, from the top again after each change of direction. */
export async function steered(s: State, steps: () => Promise<unknown>) {
  let next = steps;
  for (;;) {
    try {
      return await next();
    } catch (e) {
      if (e instanceof Blocked) next = () => endBlocked(s, e.message);
      else if (e instanceof Halt) return;
      else if (e instanceof Redirect) next = steps;
      else throw e;
    }
  }
}
