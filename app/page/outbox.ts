// The messages the thread doesn't have yet. Each keeps its `id` until then, so sending one again leaves no second one,
// and is kept in the browser, so that a failure or a reload doesn't lose it.
import { useSyncExternalStore } from "react";

import type { MessageRequest, Thread } from "../../factory/src/api/types.ts";
import { isNumber, isText, shape } from "../../factory/src/guards.ts";
import { type Failure, post } from "./send.ts";
import { allStored, store } from "./storage.ts";

type Message = MessageRequest & { thread: string; at: number };
/** One from before a reload counts as failed: nobody knows whether it arrived. */
type Progress = { state: "sending" } | { state: "sent" } | { state: "failed"; why?: Failure };
export type Outgoing = Message & { progress: Progress };

const PREFIX = "message:";
const isMessage = shape<Message>({ id: isText, text: isText, thread: isText, at: isNumber });

let outbox: Outgoing[] = allStored(PREFIX, isMessage)
  .sort((a, b) => a.at - b.at)
  .map((message) => ({ ...message, progress: { state: "failed" } }));
const listeners = new Set<() => void>();
function set(next: Outgoing[]) {
  outbox = next;
  for (const changed of listeners) changed();
}
const subscribe = (changed: () => void) => {
  listeners.add(changed);
  return () => void listeners.delete(changed);
};

/** One after the other, so that they arrive in the order they were written. */
const turns = new Map<string, Promise<void>>();

function deliver({ id, text, thread }: Message) {
  const now = (progress: Progress) => set(outbox.map((m) => (m.id === id ? { ...m, progress } : m)));
  now({ state: "sending" });
  const turn = async () => {
    await turns.get(thread);
    const answer = await post(`/${encodeURIComponent(thread)}/messages`, { id, text } satisfies MessageRequest, thread);
    now(answer.isDone ? { state: "sent" } : { state: "failed", why: answer.why });
  };
  turns.set(thread, turn());
}

export function send(thread: string, text: string) {
  const message = { id: crypto.randomUUID(), text, thread, at: Date.now() };
  store(PREFIX + message.id, message);
  set([...outbox, { ...message, progress: { state: "sending" } }]);
  deliver(message);
}

export const sendAgain = (message: Outgoing) => deliver(message);

/** A thread's message has the sender's `id` at the end of its own. */
const hasArrived = (thread: Thread, { id }: Message) => thread.messages.some((m) => m.id.endsWith(id));

/** What was written to this thread and is not in it yet. */
export function useOutbox(thread: Thread): Outgoing[] {
  const all = useSyncExternalStore(subscribe, () => outbox);
  return all.filter((m) => m.thread === thread.name && !hasArrived(thread, m));
}

/** Forgets what the thread has by now. */
export function clearArrived(thread: Thread) {
  const arrived = outbox.filter((m) => m.thread === thread.name && hasArrived(thread, m));
  if (!arrived.length) return;
  for (const { id } of arrived) store(PREFIX + id);
  set(outbox.filter((m) => !arrived.includes(m)));
}
