// Leaving a message for a live feature.
import { leave, mailLock, messageText, pending, sent } from "../run/mail.ts";
import { places } from "../run/queue.ts";
import { alive } from "../state.ts";
import { whyNoMessage } from "./allowed.ts";
import { ActionError, existing, relaunch, restart, SENT_OTHER } from "./shared.ts";

/** The message is saved as `id`. `kind` says when it is read. */
export type Steered = {
  id: string;
  kind:
    | "paused" // on resume
    | "continuing" // now: it answers the question the feature waited with
    | "queued" // the same, once there is a place
    | "in_queue" // once the feature, which was queued already, runs
    | "running" // before the next step
    | "dead"; // on resume: the run stopped unexpectedly
};

/** With the `id` of the sender, a UUID, sending it again leaves no second message. */
export function steer(o: { name: string; words: string }): Steered;
export function steer(o: { name: string; words: string; id: string }): Steered | { id: string; kind: "sent_before" };
export function steer(o: { name: string; words: string; id?: string }): Steered | { id: string; kind: "sent_before" } {
  const { name } = existing(o.name);
  if (!o.words) throw new ActionError("invalid", `What should [${name}] be told? lazyass steer ${name} <words | ->`);

  const mail = mailLock(name);
  try {
    const s = existing(name);
    const refused = whyNoMessage(s);
    const before = o.id === undefined ? undefined : sent(name, o.id);
    if (before && messageText(name, before) !== o.words) throw SENT_OTHER();
    if (before && (refused || !pending(s).includes(before))) return { id: before, kind: "sent_before" };
    if (refused === "handover_failed")
      throw new ActionError(
        "not_allowed",
        `[${name}] is stuck and can't be steered. Fix the problem in \`lazyass status ${name}\`, then: lazyass resume ${name}`,
      );
    if (refused === "ended")
      throw new ActionError(
        "not_allowed",
        `[${name}] is ${s.status} and can't be steered. Start a new feature: lazyass start --name <new-name> <what to do>`,
      );
    if (s.status === "waiting") places(); // an answer needs a place: a wrong config.toml refuses it unsaved
    // One that was left before and not handled goes on from here: whoever left it may have been killed.
    const id = before ?? leave(name, o.words, o.id);
    if (before) relaunch(name);
    if (s.status === "paused") return { id, kind: "paused" };
    if (s.status === "waiting") return { id, kind: restart(name, "waiting") === "queued" ? "queued" : "continuing" };
    if (s.status === "queued") return { id, kind: "in_queue" };
    return { id, kind: alive(s) ? "running" : "dead" };
  } finally {
    mail.close();
  }
}
