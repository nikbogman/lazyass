// Reading the user's messages with the Dispatcher. It happens in the run's process, next to whatever step goes on, so
// it saves only what a message says. A change waits in `state.change` until the run applies it: see steer.ts.
import { produce } from "../agents/agents.ts";
import { parseReply, sectionsOf } from "../agents/parse.ts";
import { blocks, contextPart, requestPart, titlePart } from "../agents/prompt.ts";
import { AGENTS, changedRecipe } from "../agents/roles.ts";
import { liveLine } from "../live.ts";
import { askedApart, dropQuestion, save, type State, update } from "../state.ts";
import { Halt, pauseIfAsked, stuck } from "./end.ts";
import { messageText, pending } from "./mail.ts";

/** How a finished or stuck feature stands. Only the first line of a reason: the rest may be what a check said. */
const standing = ({ ended }: State) =>
  ended &&
  `## How it stands\n${ended.status === "done" ? "The work is finished and its pull request is open." : `It is stuck: ${ended.reason.split("\n")[0]}`}\nA change goes on from there, on the same branch and in the same pull request.`;

/** The Dispatcher could not: why, as the reason of a stuck feature says it. */
class Unread extends Error {}

/** `isAlone`: no step runs next to it. */
async function readOne(s: State, id: string, isAlone: boolean, isStopped: () => boolean) {
  const words = messageText(s.name, id);
  // The spec that counts is that of a change which was read before and is not applied yet.
  const next = s.change && "spec" in s.change ? s.change : undefined;
  const view = next ? { ...s, title: next.title ?? s.title, recipe: next.recipe } : s;
  const spec = next?.spec ?? s.spec;
  const forced = changedRecipe(view);
  const tasks = s.plan?.tasks.map((t, i) => `${i + 1}. ${t} (${i < s.task ? "done" : "not done"})`).join("\n");
  const prompt = blocks(
    "## A message from the user\nHandle it as your instructions for messages say, and write `.lazyass/reply.md`.",
    requestPart(s),
    contextPart(s),
    titlePart(view),
    standing(s),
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
          if (isStopped()) throw new Halt();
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
  const reply = "answer" in out ? out.answer : "question" in out ? out.question : out.ack;
  // `onlyUpdate`: `lazyass update` was at work on a finished one.
  const wasDone = !!s.change?.wasDone || ended?.status === "done" || (!!s.onlyUpdate && !s.blocked);
  const question = "answer" in out ? undefined : askedApart(s); // an answer leaves the question open
  // With an open question or a change the message before this one has it.
  const isFirst = wasDone && !("answer" in out) && !s.question && !s.change;
  const goal = isFirst ? (sectionsOf(s)["Goal"] ?? "") : undefined;
  // Except here: it ends as it had before.
  if (ended && "answer" in out && !isUnread) dropQuestion(s);
  (s.messages ??= []).push({ id, words, reply, question, goal });
  if ("question" in out) Object.assign(s, { question: out.question, askedBy: id });
  else if (!("answer" in out)) {
    const from = s.change?.from ?? id;
    const change =
      "stop" in out
        ? { from, wasDone, stop: out.stop }
        : { from, wasDone, spec: out.spec, recipe: out.recipe, why: out.why, title: out.title };
    Object.assign(s, { change, question: undefined, askedBy: undefined });
  }
  save(s);
}

/** The reading of one run. Messages are read one after the other, in their order. */
export function reader(s: State) {
  let current: Promise<void> | undefined;
  let broken: { error: unknown; isTold?: boolean } | undefined;
  let isStopped = false;

  const read = (isAlone: boolean) =>
    (current ??= (async () => {
      try {
        for (let id; !broken && !isStopped && (id = pending(s)[0]);) await readOne(s, id, isAlone, () => isStopped);
      } catch (error) {
        broken = { error };
      }
    })().finally(() => (current = undefined)));

  /** Whether there is something to read, or a failure to tell. */
  const isBusy = () => (broken ? !broken.isTold : !!current || pending(s).length > 0);

  return {
    isBusy,
    /** Starts reading next to a step, if there is something to read. */
    look() {
      if (!broken && pending(s).length) void read(false);
    },
    /**
     * Waits until every message is read, between two steps. A usage limit that holds it up shows, and a pause works
     * then. A failure ends the feature here, once.
     */
    async settle() {
      let isShown = false;
      while (isBusy()) {
        if (broken) {
          broken.isTold = true;
          if (broken.error instanceof Unread) await stuck(s, broken.error.message);
          throw broken.error;
        }
        const reading = read(true);
        while (current === reading) {
          if (s.readsAt) {
            isShown = true;
            update(s, { status: "running", limitUntil: s.readsAt });
            pauseIfAsked(s);
          }
          await Promise.race([reading, Bun.sleep(100)]);
        }
      }
      if (isShown) update(s, { status: "running", limitUntil: undefined });
    },
    /**
     * Waits for the message that is being read, before a status is saved that ends the run. One that a usage limit holds
     * up is given up: it stays unread.
     */
    async quiet() {
      if (s.readsAt) isStopped = true;
      await current;
    },
    async stop() {
      isStopped = true;
      await current;
    },
  };
}
export type Reader = ReturnType<typeof reader>;
