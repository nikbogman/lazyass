// Why a thread is stuck, in words that hold nothing from outside. The saved reason may go on with what a check, a hook,
// a program or an agent said, and that can be anywhere in it, also on the first line. So nothing is cut out of it:
// each reason that lazyass writes is known here by how it starts, and gives a sentence from this file.
// A reason that is new or reworded elsewhere gets the general sentence until it is added.
import { FAILED_INSIDE, LEFT_OUT, type State } from "./state.ts";
import { step } from "./step.ts";

const WHO = "The (Dispatcher|Planner|Explorer|Builder|Reviewer|Verifier)";

/** `$1` and `$2` may only take numbers and words that are written out here. */
const KNOWN: [RegExp, string][] = [
  [/^Checks still fail after (\d+) attempts( \((?:task \d+\/\d+|fixing, round \d+)\))\./, "$&"],
  [/^Checks still fail after (\d+) attempts/, "Checks still fail after $1 attempts."],
  [
    /^The checks already fail on the untouched code, so (?:a failing test would prove nothing|unchanged behaviour couldn't be shown)\./,
    "$&",
  ],
  [/^The checks still don't fail after \d+ attempts at a test, so nothing shows the bug\./, "$&"],
  [/^The Builders? changed nothing\./, "$&"],
  [/^The Builder removed nothing that was listed\./, "$&"],
  [new RegExp(`^${WHO} touched forbidden files`), "The $1 touched forbidden files. Nothing was pushed."],
  [/^Forbidden files on the branch/, "There are forbidden files on the branch. Nothing was pushed."],
  [new RegExp(`^${WHO} failed:`), "The $1 failed."],
  [
    new RegExp(`^${WHO}'s (?:spec|reply|plan|cause|removals|findings|verified|bigger)\\.md was rejected twice\\.`),
    "$&",
  ],
  [/^The Planner rejected the corrected spec too/, "The Planner rejected the corrected spec too."],
  [/^not found:/, "The Explorer did not find the cause of the bug."],
  [/^nothing to remove:/, "The Explorer found nothing to remove."],
  [/^too big:/i, "The request is too big for one thread."],
  [/^Setup failed\./, "$&"],
  [/^Still blocking after \d+ review rounds/, "$&."],
  [/^The same finding was blocking in 3 reviews/, "$&."],
  [/^Handover failed:/, "The pull request could not be made or brought up to date."],
  [/^The update from \S+ failed, and so did undoing it:/, "The update failed, and so did undoing it."],
  [/^The update from \S+ failed\./, "The update failed."],
  [
    /^\S+ has a rule that makes git ignore \.lazyass\/map, so new files of the feature map would get lost\. Take it out there\./,
    "What it is updated from makes git ignore .lazyass/map, so new files of the feature map would get lost. Take that rule out there.",
  ],
  [new RegExp(`${LEFT_OUT.source}(?: What was done for it is on the branch lazyass/[a-z0-9-]+\\.)?`), "$&"],
  [/^Its worktree is incomplete: a cancel did not finish\./, "A cancel did not finish. Cancel it again."],
];

/** The sentence for a reason, or nothing if it is not known. */
export function knownReason(reason: string): string | undefined {
  // It goes on with why, which may be another reason.
  const undone = /^The update from \S+ failed and was undone: /.exec(reason)?.[0];
  if (undone)
    return ["The update failed and was undone.", knownReason(reason.slice(undone.length))].filter(Boolean).join(" ");
  for (const [start, sentence] of KNOWN) {
    const found = start.exec(reason);
    if (found) return found[0].replace(start, sentence);
  }
}

const REST = "The computer it runs on has the rest.";
const MORE = { notes: "The notes tell more.", review: "The review tells more." };

/**
 * `lastStep`: what the feature did when its last agent ran. `more`: what the thread has that tells more about the reason. If
 * the reason goes on, the sentence points there.
 */
export function reasonOf(
  s: Extract<State, { status: "stuck" }>,
  { lastStep, more }: { lastStep?: string; more?: "notes" | "review" },
): string {
  if (s.reason.startsWith(FAILED_INSIDE)) return `The factory itself failed at this step: ${step(s)}. ${REST}`;
  // These two phases come after getting stuck, and don't say where that was.
  const at = (s.phase === "blocked" || s.phase === "handover") && lastStep ? lastStep : step(s);
  const known = knownReason(s.reason) ?? `It stopped unexpectedly at this step: ${at}.`;
  if (known === s.reason.trim()) return known;
  return `${known} ${more ? MORE[more] : REST}`;
}
