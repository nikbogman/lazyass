// Leaving a message for a feature. One that is done or stuck goes on from it, in the same pull request.
import { rmSync } from "node:fs";

import { forbidden, listForbidden } from "../branch.ts";
import { alive, lock } from "../lock.ts";
import { leave, mailLock, messageText, pauseFile, pending, sent, takeBack } from "../run/mail.ts";
import { places } from "../run/queue.ts";
import { dropQuestion, hasEnded, load, type State, update } from "../state.ts";
import { whyNoMessage } from "./allowed.ts";
import { ActionError, existing, launch, refuse, relaunch, restart, SENT_OTHER } from "./shared.ts";
import { behindGitHub, notCheckedOut, notCommitted, notOpen, type Why } from "./untouched.ts";

/** The message is saved as `id`. `kind` says when it is read. */
export type Steered = {
  id: string;
  kind:
    | "paused" // on resume
    | "paused_reading" // at once; it stays paused
    | "continuing" // now: the feature waited for an answer, or had ended
    | "queued" // the same, once there is a place
    | "in_queue" // once the feature, which was queued already, runs
    | "running" // at once; a change is made before the next step
    | "after_spec" // once the first spec is written
    | "unread" // not by this run: its Dispatcher failed
    | "dead"; // on resume: the run stopped unexpectedly
};

/** Whether a message to it wakes up finished or stuck work. It may have asked something back since. */
const wakesUp = (s: State) => hasEnded(s) || (s.status === "waiting" && !!s.ended);

/** Why a change to finished or stuck work would lose something, or could never be published. */
async function cannotGoOn(s: State): Promise<Why | undefined> {
  const gone = s.prUrl ? await notOpen(s, s.prUrl) : undefined;
  if (gone) stopWaiting(s.name);
  const found = gone ?? (await notCheckedOut(s)) ?? (await notCommitted(s));
  if (found) return found;
  const bad = await forbidden(s);
  if (bad.size)
    return {
      why: `forbidden files on its branch: ${listForbidden(bad)}. Nothing can be pushed from it.`,
      text: "there are forbidden files on its branch, so nothing can be pushed from it.",
    };
  if (s.prUrl) return behindGitHub(s).catch(refuse("failed", "origin could not be fetched. Check your connection."));
}

/** Notes how it ended, so that it ends the same way if nothing is to be changed. */
function wake(s: State): boolean {
  if (!hasEnded(s) || whyNoMessage(s)) return false;
  const { phase } = s;
  s.ended =
    s.status === "done" ? { status: s.status, prUrl: s.prUrl, phase } : { status: s.status, reason: s.reason, phase };
  if (s.askedBy === undefined) s.question = undefined; // an older version may have left one that was answered
  rmSync(pauseFile(s.name), { force: true }); // it was for the run that ended
  return true;
}

/** Leaves the message only once it is sure that the feature goes on: something else may be at it, such as an update. */
function goOn({ name, status }: State, before: string | undefined, leaveIt: () => string): Steered {
  let id = before;
  let got: ReturnType<typeof restart>;
  try {
    got = restart(name, status, (s) => {
      if (hasEnded(s) && !wake(s)) return false;
      id ??= leaveIt();
      return true;
    });
  } catch (e) {
    if (id && !before && load(name)?.status === status) takeBack(name, id);
    throw e;
  }
  if (!got || !id) throw new ActionError("failed", `[${name}] is busy. Try again in a moment.`);
  return { id, kind: got === "queued" ? "queued" : "continuing" };
}

/** The pull request is over, so the change that a question was asked about can't be made anymore. */
function stopWaiting(name: string) {
  const held = lock(name, 1000);
  if (!held) return; // something else is at it
  try {
    const s = load(name);
    if (s?.status !== "waiting" || !s.ended) return;
    dropQuestion(s);
    update(s, { ...s.ended, ended: undefined });
  } finally {
    held.close();
  }
}

type Message = { name: string; words: string; id?: string };
type Outcome = Steered | { id: string; kind: "sent_before" };

/** Leaves the message, unless the feature has to be looked at first: `isLookedAt` says that this was done. */
function deliver({ name, words, id: sender }: Message, isLookedAt: boolean): Outcome | "look_first" {
  const mail = mailLock(name);
  try {
    const s = existing(name);
    const refused = whyNoMessage(s);
    const before = sender === undefined ? undefined : sent(name, sender);
    if (before && messageText(name, before) !== words) throw SENT_OTHER();
    if (before && (refused || !pending(s).includes(before))) return { id: before, kind: "sent_before" };
    if (refused === "resume_first")
      throw new ActionError("not_allowed", `[${name}] this thread is stuck. Resume it first.`, {
        full: `[${name}] is stuck and can't be steered. Fix the problem in \`lazyass status ${name}\`, then: lazyass resume ${name}`,
      });
    if (refused === "ended")
      throw new ActionError("not_allowed", `[${name}] this thread has ended.`, {
        full: `[${name}] is ${s.status} and can't be steered. Start a new feature: lazyass start --name <new-name> <what to do>`,
      });
    if (wakesUp(s) && !isLookedAt) return "look_first";
    if (wakesUp(s) || s.status === "waiting") places(); // it needs a place: a wrong config.toml refuses it unsaved
    // One that was left before and not handled goes on from here: whoever left it may have been killed.
    if (hasEnded(s) || s.status === "waiting") return goOn(s, before, () => leave(name, words, sender));
    const id = before ?? leave(name, words, sender);
    if (before) relaunch(name);
    if (s.status === "paused") {
      if (!s.spec) return { id, kind: "paused" };
      launch(name); // it reads, and leaves at once if another one is at it already
      return { id, kind: "paused_reading" };
    }
    if (s.status === "queued") return { id, kind: "in_queue" };
    if (!alive(s)) return { id, kind: "dead" };
    if (s.unread) return { id, kind: "unread" };
    return { id, kind: !s.ended && s.phase === "dispatch" ? "after_spec" : "running" };
  } finally {
    mail.close();
  }
}

/** With the `id` of the sender, a UUID, sending it again leaves no second message. */
export async function steer(o: { name: string; words: string }): Promise<Steered>;
export async function steer(o: Message): Promise<Outcome>;
export async function steer(o: Message): Promise<Outcome> {
  const { name } = existing(o.name);
  if (!o.words) throw new ActionError("invalid", `What should [${name}] be told? lazyass steer ${name} <words | ->`);
  const first = deliver(o, false);
  if (first !== "look_first") return first;
  // Without a lock: asking GitHub takes a while, and nothing runs. The run looks again before it pushes.
  const found = await cannotGoOn(existing(name));
  if (found) throw new ActionError("not_allowed", `[${name}] ${found.text}`, { full: `[${name}] ${found.why}` });
  const second = deliver(o, true);
  if (second === "look_first") throw new Error("It was looked at.");
  return second;
}
