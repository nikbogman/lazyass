// The feature recipe: Planner, a Builder per task, then Reviewer and Builder in a loop.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { produce } from "../agents/agents.ts";
import { markdown, stateFile } from "../agents/files.ts";
import {
  blocks,
  checksPart,
  contextPart,
  listFindings,
  mapNote,
  offLimitsPart,
  requestPart,
  said,
  specPart,
  visibleAsk,
} from "../agents/prompt.ts";
import { AGENTS } from "../agents/roles.ts";
import { appHelp, verify } from "../app-checks/verify.ts";
import { branchOf, changedFiles, hasChanges } from "../branch.ts";
import { git } from "../git.ts";
import { worktreeDir } from "../paths.ts";
import { block, stuck } from "../run/end.ts";
import { between } from "../run/steer.ts";
import { type Plan, save, type State, update } from "../state.ts";
import { buildUntilGreen } from "./build.ts";
import { movedUpSoFar } from "./move-up.ts";

const revision = (s: State, plan: Plan) =>
  `## The plan so far\n${plan.text}\n\n## Revise it\nThe spec has changed. ` +
  (s.task
    ? `Tasks 1 to ${s.task} are done: keep them first, with the same numbers and titles. `
    : "No task is done yet. ") +
  "Revise the rest to meet the spec, adding tasks that undo or adapt finished work where needed. Write the whole plan.";

/** A cleanup whose direction changed after the list was made. The Planner has no shell to see what was done. */
async function cleanupSoFar(s: State) {
  if (!s.removals) return;
  const tests = s.addedTests?.files.map((f) => `\`${f}\``).join(", ");
  return blocks(
    "## Work done before the change of direction\nThis started as a cleanup. Any commits so far are on the branch, and the checks may fail now.",
    `### What the Explorer listed\n${s.removals.text}`,
    `### Tests added first\n${tests ?? "None."}`,
    `### Files changed on the branch so far\n${(await changedFiles(s)) || "None."}`,
  );
}

/** Afterwards there is a plan, or the spec has to be written again. */
export async function plan(s: State) {
  await between(s);
  update(s, { phase: "plan" });
  const prompt = blocks(
    requestPart(s),
    contextPart(s),
    said(s),
    specPart(s),
    s.replan && s.plan && revision(s, s.plan),
    // A bug whose direction changed after the cause was found. Its failing test may be committed, without the fix.
    s.cause &&
      `## Work done before the change of direction\nThis started as a bug fix. Any commits so far are on the branch, and the checks may fail now.\n\n${s.cause.text}`,
    await cleanupSoFar(s),
    await movedUpSoFar(s),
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

/** How a recipe reviews: its limits, its checklist, and what the Reviewer and the fixing Builder are told. */
export type Reviewing = {
  attempts: number;
  rounds: number;
  checklist: string;
  forReviewer: () => string | Promise<string>;
  forBuilder: string;
};

/** What the last review said. Each review repeats the earlier notes that still hold. */
export const lastReview = (s: State) => s.reviews.at(-1) ?? [];

async function review(s: State, o: Reviewing) {
  update(s, { phase: "review" });
  const diff = await git(worktreeDir(s.name), [
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    s.baseSha,
    `refs/heads/${branchOf(s.name)}`,
    "--",
  ]);
  const patch = stateFile(s, "diff.patch");
  mkdirSync(dirname(patch), { recursive: true });
  rmSync(patch, { recursive: true, force: true }); // never write through a link
  writeFileSync(patch, diff);
  // Every blocking finding so far, so a fixed one that returns gets its old id.
  // The Verifier's (V) are its own to repeat.
  const blocking = [
    ...new Map(
      s.reviews
        .flat()
        .filter((f) => f.blocking && !f.id.startsWith("V"))
        .map((f) => [f.id, f]),
    ).values(),
  ];
  const notes = lastReview(s).filter((f) => !f.blocking);
  const prompt = blocks(
    requestPart(s),
    said(s),
    specPart(s),
    await o.forReviewer(),
    mapNote(s, true),
    `## Checks\nThese pass on this code:\n${s.config.check.join("\n")}`,
    "## The change\n`.lazyass/diff.patch` is the whole diff of this feature. Read it, then the code around it.",
    blocking.length && `## Blocking findings of earlier rounds\n${listFindings(blocking)}`,
    notes.length && `## Notes of the last round\n${listFindings(notes)}`,
  );
  const out = await produce(s, AGENTS.reviewer, prompt, { part: `Checklist: ${o.checklist}` });
  s.reviews.push(out.findings);
  save(s);
}

export function featureReviewing({ plan }: State): Reviewing {
  const { meta } = markdown("recipes/feature.md");
  const text = plan?.text ?? "";
  return {
    attempts: Number(meta.attempts),
    rounds: Number(meta.rounds),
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

/** Reviewer and Builder in turn until nothing blocking is left. */
export async function reviewLoop(s: State, o: Reviewing) {
  const { attempts, rounds } = o;
  for (;;) {
    const last = s.reviews.at(-1);
    if (!last || s.reviews.length === s.fixed) {
      if (!(await hasChanges(s))) block(s, "The Builders changed nothing.");
      await between(s);
      await review(s, o);
      continue;
    }
    let blocking = last.filter((f) => f.blocking);
    if (!blocking.length) {
      // A clean review: now the app. What it finds joins this round.
      await verify(s, last);
      blocking = last.filter((f) => f.blocking);
      if (!blocking.length) return;
    }
    const names = (list: typeof blocking) => list.map((f) => `${f.id} ${f.title}`).join("; ");
    const counted = s.reviews.slice(s.roundsFrom ?? 0);
    if (counted.length >= rounds) return stuck(s, `Still blocking after ${rounds} review rounds: ${names(blocking)}`);
    const repeated = blocking.filter((f) => counted.filter((r) => r.some((x) => x.id === f.id)).length >= 3);
    if (repeated.length) return stuck(s, `The same finding was blocking in 3 reviews: ${names(repeated)}`);
    const job = blocks(o.forBuilder, listFindings(blocking), appHelp(s, blocking));
    await buildUntilGreen(s, { attempts, job, level: "strong" });
    update(s, { fixed: s.fixed + 1, phase: "review" });
  }
}
