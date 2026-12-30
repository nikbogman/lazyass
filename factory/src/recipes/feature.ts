// The feature recipe: Planner, a Builder per task, then Reviewer and Builder in a loop.
import { rmSync } from "node:fs";

import { produce } from "../agents/agents.ts";
import { stateFile } from "../agents/files.ts";
import { asked, blocks, checksPart, listFiles, offLimitsPart, visibleAsk } from "../agents/prompt.ts";
import { AGENTS } from "../agents/roles.ts";
import { changedFiles, hasChanges } from "../branch.ts";
import { stuck } from "../run/end.ts";
import { between } from "../run/steer.ts";
import { type Plan, save, type State, update } from "../state.ts";
import { buildUntilGreen, limitsOf } from "./build.ts";
import { movedUpSoFar } from "./move-up.ts";
import { type Reviewing, reviewLoop } from "./review.ts";

const revision = (s: State, plan: Plan) =>
  `## The plan so far\n${plan.text}\n\n## Revise it\nThe spec has changed. ` +
  (s.task
    ? `Tasks 1 to ${s.task} are done: keep them first, with the same numbers and titles. `
    : "No task is done yet. ") +
  "Revise the rest to meet the spec, adding tasks that undo or adapt finished work where needed. Write the whole plan.";

/** A cleanup whose direction changed after the list was made. The Planner has no shell to see what was done. */
async function cleanupSoFar(s: State) {
  if (!s.removals) return;
  const tests = s.addedTests && listFiles(s.addedTests.files);
  return blocks(
    "## Work done before the change of direction\nThis started as a cleanup. Any commits so far are on the branch, and the checks may fail now.",
    `### What the Explorer listed\n${s.removals.text}`,
    `### Tests added first\n${tests ?? "None."}`,
    `### Files changed on the branch so far\n${(await changedFiles(s)) || "None."}`,
  );
}

/** A quick that was finished, or had begun, when the user asked for a change that needs a plan. */
async function workSoFar(s: State) {
  if (s.plan || s.cause || s.removals || s.movedUp || !(await hasChanges(s))) return;
  return blocks(
    "## Work done before the last change of the spec\nIts commits are on the branch, and the checks may fail now. Plan only what is still missing or has to change.",
    `### Files changed on the branch so far\n${await changedFiles(s)}`,
  );
}

/** Afterwards there is a plan, or the spec has to be written again. */
export async function plan(s: State) {
  await between(s);
  update(s, { phase: "plan" });
  const prompt = blocks(
    asked(s),
    s.replan && s.plan && revision(s, s.plan),
    // A bug whose direction changed after the cause was found. Its failing test may be committed, without the fix.
    s.cause &&
      `## Work done before the change of direction\nThis started as a bug fix. Any commits so far are on the branch, and the checks may fail now.\n\n${s.cause.text}`,
    await cleanupSoFar(s),
    await movedUpSoFar(s),
    await workSoFar(s),
    checksPart(s),
    offLimitsPart(s),
    visibleAsk(s, "between ## Depends on and ## Task 1"),
  );
  const out = await produce(s, AGENTS.planner, prompt);
  if ("problem" in out) {
    if (s.specProblem) return stuck(s, `The Planner rejected the corrected spec too: ${out.problem}`);
    rmSync(stateFile(s, "spec.md"), { force: true }); // or the Dispatcher step would keep it
    update(s, { specProblem: out.problem, spec: undefined });
  } else update(s, { plan: out, replan: false });
}

export function featureReviewing({ plan }: State): Reviewing {
  const text = plan?.text ?? "";
  return {
    ...limitsOf("feature"),
    checklist: "spec",
    forReviewer: () => `## Plan\n${text}`,
    forBuilder: `## Plan\n${text}\n\n## Your job: fix these review findings\nAll tasks are done. A reviewer found these; fix all of them.`,
  };
}

export async function feature(s: State, { text, tasks }: Plan) {
  const reviewing = featureReviewing(s);
  const { attempts } = reviewing;
  while (s.task < tasks.length) {
    const job = `## Plan\n${text}\n\n## Your task\nTask ${s.task + 1} of ${tasks.length}: ${tasks[s.task]}\nDo only this task. Earlier tasks are done; later ones are for other Builders.`;
    await buildUntilGreen(s, { attempts, job });
    s.task++;
    if (s.task === tasks.length) s.phase = "review";
    save(s);
  }
  await reviewLoop(s, reviewing);
}
