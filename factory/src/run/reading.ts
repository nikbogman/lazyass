// Reading the user's messages with the Dispatcher. It happens in the run's process, next to whatever step goes on, so
// it saves only what a message says. A change waits in `state.change` until the run applies it: see steer.ts. A paused
// feature has a process for its reading alone.
import { existsSync } from "node:fs";

import { produce } from "../agents/agents.ts";
import { parseReply, sectionsOf } from "../agents/parse.ts";
import { blocks, contextPart, requestPart, titlePart } from "../agents/prompt.ts";
import { AGENTS, changedRecipe } from "../agents/roles.ts";
import { liveLine } from "../live.ts";
import { askedApart, dropQuestion, save, type State, update } from "../state.ts";
import { step } from "../step.ts";
import { canStop, Halt, pauseIfAsked, stuck } from "./end.ts";
import { messageText, pauseFile, pending } from "./mail.ts";

/** How a finished or stuck feature stands. Only the first line of a reason: the rest may be what a check said. */
const standing = ({ ended }: State) =>
  ended &&
  `## How it stands\n${ended.status === "done" ? "The work is finished and its pull request is open." : `It is stuck: ${ended.reason.split("\n")[0]}`}\nA change goes on from there, on the same branch and in the same pull request.`;

/** What lazyass adds to the reply of a change: when it comes, and what it costs. */
const AFTER = "I'll do this after the current task.";
const STOPPED = "I stopped the current task, because this changes it.";
const STOPPED_DROPPED = "I stopped the current task and dropped its unfinished work, because this changes it.";
const ON_RESUME = "I'll do this once you resume.";
const DROPPED_ON_RESUME = "When you resume, I'll drop the unfinished task, because this changes it, and do this.";

/** When the change is made, if there is anything to say about it. `isBetween`: the run waits between two steps. */
function when(s: State, isDropping: boolean, isBetween: boolean): string | undefined {
  if (s.status === "paused") return isDropping && s.begun ? DROPPED_ON_RESUME : ON_RESUME;
  if (isDropping) return s.begun ? STOPPED_DROPPED : STOPPED;
  if (!isBetween) return AFTER;
}

/** The Dispatcher could not: why, as the reason of a stuck feature says it. */
class Unread extends Error {}

type Run = {
  /** No step runs next to it. */
  isAlone: boolean;
  /** Whether to stop waiting for a usage limit, and leave the message unread. */
  givesUp: () => boolean;
  /** The run waits between two steps, so what is read here is saved with what it does next. */
  isBetween: () => boolean;
};

async function readOne(s: State, id: string, { isAlone, givesUp, isBetween }: Run) {
  const words = messageText(s.name, id);
  // The spec that counts is that of a change which was read before and is not applied yet.
  const next = s.change?.spec ? s.change : undefined;
  const view = next ? { ...s, title: next.title ?? s.title, recipe: next.recipe ?? s.recipe } : s;
  const spec = next?.spec ?? s.spec;
  const forced = changedRecipe(view);
  const tasks = s.plan?.tasks.map((t, i) => `${i + 1}. ${t} (${i < s.task ? "done" : "not done"})`).join("\n");
  const prompt = blocks(
    "## A message from the user\nHandle it as your instructions for messages say, and write `.lazyass/reply.md`.",
    requestPart(s),
    contextPart(s),
    titlePart(view),
    standing(s),
    !s.ended && `## The current step\n${step(s)}${s.phase === "check" ? " (running the checks)" : ""}`,
    s.messages?.length &&
      `## Earlier messages and your replies\n${s.messages.map((m, i) => `### Message ${i + 1}\n${m.words}\n### Reply ${i + 1}\n${m.reply}`).join("\n\n")}`,
    spec ? `## Current spec\n${spec}` : "## Current spec\nNone yet.",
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

  const { ended } = s;
  // An ended one stays as it is when its message can't be read, and when the change can't be made.
  let isUnread = false;
  const failed = (why: string) => {
    isUnread = true;
    return { answer: `I could not read this: ${why}. Nothing changed. Send it again.` };
  };
  const agent = {
    ...AGENTS.dispatcherReply,
    parse: (text: string) => parseReply(text, s.request, forced),
    ...(ended && { failed }),
  };
  const read = await produce(
    s,
    agent,
    prompt,
    {},
    {
      memo: {},
      stuck: (why) => {
        throw new Unread(why);
      },
      // It waits for the limit by itself. Nothing else does, so the status of the run stays.
      wait: async (until) => {
        update(s, { readsAt: until });
        while (Date.now() < until) {
          if (givesUp()) throw new Halt();
          await Bun.sleep(200);
        }
        update(s, { readsAt: undefined });
      },
      // The line is that of the work. Only a message to ended work is all there is to show.
      watch: ended ? () => liveLine(s) : undefined,
      // Next to a step, what that one has in the worktree would be taken for the Dispatcher's.
      isChecked: () => isAlone,
    },
  );
  const isRefused = ended && "stop" in read;
  const out = isRefused ? { answer: `Nothing changed. This is ${read.stop}` } : read;
  // From the save on, the drop is made whatever happens next, so the reply may say so.
  const drop = !!next?.drop || ("drop" in out && !!out.drop && canStop(s)) || undefined;
  const note = "spec" in out && !("stop" in out) && !ended ? when(s, !!drop, isBetween()) : undefined;
  const reply =
    "answer" in out ? out.answer : "question" in out ? out.question : [out.ack, note].filter(Boolean).join("\n\n");
  // `onlyUpdate`: `lazyass update` was at work on a finished one, in a state of an older version.
  const wasDone = !!(s.change?.wasDone || s.finished || ended?.status === "done" || (s.onlyUpdate && !s.blocked));
  const question = "answer" in out ? undefined : askedApart(s); // an answer leaves the question open
  // With an open question or a change the message before this one has it.
  const isFirst = wasDone && !("answer" in out) && !s.question && !s.change;
  const goal = isFirst ? (sectionsOf(s)["Goal"] ?? "") : undefined;
  // Except here: it ends as it had before.
  if (ended && "answer" in out && !isUnread) dropQuestion(s);
  (s.messages ??= []).push({ id, words, reply, question, goal });
  if ("question" in out) Object.assign(s, { question: out.question, askedBy: id, openFrom: s.openFrom ?? id });
  else if (!("answer" in out)) {
    const from = s.change?.from ?? s.openFrom ?? id;
    const change =
      "stop" in out
        ? { ...next, from, wasDone, stop: out.stop } // what was accepted before stays
        : { from, wasDone, spec: out.spec, recipe: out.recipe, why: out.why, title: out.title, drop };
    Object.assign(s, { change, question: undefined, askedBy: undefined, openFrom: undefined });
  }
  // A question that the run asks next would look open to `status --wait` for a moment.
  if (!(s.question !== undefined && isBetween() && !pending(s).length)) save(s);
}

/** The reading of one run. Messages are read one after the other, in their order. */
export function reader(s: State, drop: () => Promise<void>) {
  let current: Promise<void> | undefined;
  let broken: { error: unknown; isTold?: boolean } | undefined;
  let isSettling = false;
  let isPausing = false;
  let isEnding = false;

  const isPauseAsked = () => existsSync(pauseFile(s.name));
  /** A usage limit has the next message wait. */
  const isHeld = () => !!s.readsAt && s.readsAt > Date.now();
  // A run that is about to end or to pause waits for no limit. Else the message waits with the run.
  const givesUp = () => isEnding || ((isSettling || isPausing) && isPauseAsked());

  const read = (isAlone: boolean) =>
    (current ??= (async () => {
      try {
        for (let id; !broken && !isEnding && (id = pending(s)[0]);)
          await readOne(s, id, { isAlone, givesUp, isBetween: () => isSettling });
      } catch (error) {
        if (error instanceof Halt) return; // given up
        broken = { error };
        update(s, { unread: true });
      }
    })().finally(() => (current = undefined)));

  /** Whether there is something to read, or a failure to tell. */
  const isBusy = () => (broken ? !broken.isTold : !!current || pending(s).length > 0);

  return {
    isBusy,
    /** A failed reading. Nothing more is read or changed in this run. */
    isBroken: () => !!broken,
    /** Starts reading next to a step, if there is something to read. */
    look() {
      if (!broken && pending(s).length) void read(false);
    },
    /**
     * Waits until every message is read, between two steps. A usage limit that holds it up shows, and a pause works
     * then. A failure ends the feature here, once.
     */
    async settle() {
      isSettling = true;
      try {
        while (isBusy()) {
          if (broken) {
            broken.isTold = true;
            await drop(); // a stop that was saved before holds
            if (broken.error instanceof Unread) await stuck(s, broken.error.message);
            throw broken.error;
          }
          if (isHeld() && isPauseAsked()) await pauseIfAsked(s);
          const reading = read(true);
          while (current === reading) {
            // Only a change is saved, and a limit that is over is dropped.
            if (s.status !== "running" || s.limitUntil !== s.readsAt)
              update(s, { status: "running", limitUntil: s.readsAt });
            await Promise.race([reading, Bun.sleep(100)]);
          }
        }
        if (s.status === "running" && s.limitUntil) update(s, { status: "running", limitUntil: undefined });
      } finally {
        isSettling = false;
      }
    },
    /** What a pause lets happen first: every message is read, unless a usage limit holds it up. */
    async beforePause() {
      isPausing = true;
      try {
        await current;
        while (!broken && !isHeld() && pending(s).length) await read(false);
      } finally {
        isPausing = false;
      }
    },
    /**
     * For a run that ends: waits for the message that is being read, which is saved then. One that a usage limit holds
     * up is given up: it stays unread.
     */
    async stop() {
      isEnding = true;
      await current;
    },
  };
}
export type Reader = ReturnType<typeof reader>;
