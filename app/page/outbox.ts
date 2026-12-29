// The messages the thread doesn't have yet. Each keeps its `id` until then, so sending one again leaves no second one,
// and is kept in the tab, so that a failure or a reload doesn't lose it.
import type { MessageRequest, Thread } from "../../factory/src/api/types.ts";
import { isNumber, isText, maybe, shape } from "../../factory/src/guards.ts";
import { type Failure, isFailure, post } from "./send.ts";
import { allStored, shared, store } from "./storage.ts";

/** `why`: the reason it was refused, for after a reload. */
type Message = MessageRequest & { thread: string; at: number; why?: Failure };
/** One from before a reload counts as failed. Without a reason nobody knows whether it arrived. */
type Progress = { state: "sending" } | { state: "sent" } | { state: "failed"; why?: Failure };
export type Outgoing = Message & { progress: Progress };

const PREFIX = "message:";
const isMessage = shape<Message>({ id: isText, text: isText, thread: isText, at: isNumber, why: maybe(isFailure) });

const outbox = shared<Outgoing[]>(
  allStored(PREFIX, isMessage)
    .sort((a, b) => a.at - b.at)
    .map(({ why, ...message }) => ({ ...message, progress: { state: "failed", why } })),
);

/** One after the other, so that they arrive in the order they were written. */
const turns = new Map<string, Promise<void>>();

function deliver({ id, text, thread, at }: Message) {
  const now = (progress: Progress) => {
    if (!outbox.get().some((m) => m.id === id)) return; // the thread has it by now, or the user removed it
    outbox.set(outbox.get().map((m) => (m.id === id ? { ...m, progress } : m)));
    const why = progress.state === "failed" ? progress.why : undefined;
    // A reload can change these two.
    const isKept = why && why.code !== "offline" && why.code !== "logged_out";
    store(PREFIX + id, { id, text, thread, at, why: isKept ? why : undefined } satisfies Message);
  };
  now({ state: "sending" });
  const turn = async () => {
    await turns.get(thread);
    const answer = await post(`/${encodeURIComponent(thread)}/messages`, { id, text } satisfies MessageRequest, thread);
    now(answer.isDone ? { state: "sent" } : { state: "failed", why: answer.why });
  };
  turns.set(thread, turn());
}

export function send(thread: string, { id, text }: MessageRequest) {
  const message = { id, text, thread, at: Date.now() };
  outbox.set([...outbox.get(), { ...message, progress: { state: "sending" } }]);
  deliver(message);
}

export const sendAgain = (message: Outgoing) => deliver(message);

/** A thread's message has the sender's `id` at the end of its own. */
const hasArrived = (thread: Thread, { id }: Message) => thread.messages.some((m) => m.id.endsWith(id));

/** What was written to this thread and is not in it yet. */
export function useOutbox(thread: Thread): Outgoing[] {
  return outbox.use().filter((m) => m.thread === thread.name && !hasArrived(thread, m));
}

export function remove(gone: Outgoing[]) {
  for (const { id } of gone) store(PREFIX + id);
  outbox.set(outbox.get().filter((m) => !gone.some(({ id }) => id === m.id)));
}

/** Forgets what the thread has by now. */
export function clearArrived(thread: Thread) {
  const arrived = outbox.get().filter((m) => m.thread === thread.name && hasArrived(thread, m));
  if (arrived.length) remove(arrived);
}
