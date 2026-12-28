// The feature recipe: Planner, a Builder per task, then Reviewer and Builder in a loop.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { markdown, offLimits, plannerPermissions, produce, reviewerPermissions, stateFile } from "./agents.ts";
import { buildUntilGreen } from "./build.ts";
import { branchOf, git, hasChanges } from "./git.ts";
import { block, handover, lastNotes, listFindings, stuck } from "./handover.ts";
import { parseFindings, parsePlan } from "./parse.ts";
import { save, type State, worktreeDir } from "./state.ts";
import { between, said } from "./steer.ts";
import { appHelp, mapNote, verify, visibleAsk } from "./verify.ts";

const revision = (s: State) =>
  `## The plan so far\n${s.plan!.text}\n\n## Revise it\nThe spec has changed. ` +
  (s.task
    ? `Tasks 1 to ${s.task} are done: keep them first, with the same numbers and titles. `
    : "No task is done yet. ") +
  "Revise the rest to meet the spec, adding tasks that undo or adapt finished work where needed. Write the whole plan.";

/** A revised plan keeps what is done, and has something left to build when everything was. */
function revised(s: State, out: ReturnType<typeof parsePlan>) {
  if (!s.replan || !s.plan || !("tasks" in out)) return out;
  if (s.plan.tasks.slice(0, s.task).some((title, i) => out.tasks[i] !== title))
    return { error: `Tasks 1 to ${s.task} are done: keep them first, with the same titles.` };
  // Without one, nothing would run the checks on what the change leaves behind.
  if (out.tasks.length <= s.task)
    return {
      error: `Tasks 1 to ${s.task} are done. Add at least one after them: for the change, or to clean up what is no longer wanted and check the rest.`,
    };
  return out;
}

/** False: the feature has ended. Otherwise there is a plan, or the spec has to be written again. */
export async function plan(s: State): Promise<boolean> {
  await between(s);
  s.phase = "plan";
  save(s);
  const prompt = [
    `## Request (the user's exact words)\n${s.request}`,
    s.context && `## Context from the chat (not the user's words)\n${s.context}`,
    said(s),
    `## Spec\n${s.spec}`,
    s.replan && s.plan && revision(s),
    // A bug whose direction changed after the cause was found. Its failing test may be committed, without the fix.
    s.cause &&
      `## Work done before the change of direction\nThis started as a bug fix. Any commits so far are on the branch, and the checks may fail now.\n\n${s.cause.text}`,
    `## Check commands\n${s.config.check.join("\n")}`,
    `## Off limits\n${offLimits(s).join("\n")}`,
    visibleAsk(s, "between ## Files and ## Task 1"),
  ]
    .filter(Boolean)
    .join("\n\n");
  const out = await produce(
    s,
    "planner",
    "plan.md",
    (text) => revised(s, parsePlan(text, !!s.config.verify)),
    prompt,
    plannerPermissions(s),
  );
  if (!out) return false;
  if ("problem" in out) {
    if (s.specProblem) {
      await stuck(s, `The Planner rejected the corrected spec too: ${out.problem}`);
      return false;
    }
    rmSync(stateFile(s, "spec.md"), { force: true }); // or the Dispatcher step would keep it
    s.specProblem = out.problem;
    s.spec = undefined;
  } else Object.assign(s, { plan: out, replan: false });
  save(s);
  return true;
}

/** How a recipe reviews: its limits, its checklist, and what the Reviewer and the fixing Builder are told. */
export type Reviewing = {
  attempts: number;
  rounds: number;
  checklist: string;
  forReviewer: () => string;
  forBuilder: string;
};

async function review(s: State, o: Reviewing): Promise<boolean> {
  s.phase = "review";
  save(s);
  const diff = await git(worktreeDir(s.name), [
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    s.baseSha,
    `refs/heads/${branchOf(s.name)}`,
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
  const notes = lastNotes(s);
  const prompt = [
    `## Request (the user's exact words)\n${s.request}`,
    said(s),
    `## Spec\n${s.spec}`,
    o.forReviewer(),
    mapNote(s, true),
    `## Checks\nThese pass on this code:\n${s.config.check.join("\n")}`,
    "## The change\n`.lazyass/diff.patch` is the whole diff of this feature. Read it, then the code around it.",
    blocking.length && `## Blocking findings of earlier rounds\n${listFindings(blocking)}`,
    notes.length && `## Notes of the last round\n${listFindings(notes)}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  const out = await produce(s, "reviewer", "findings.md", parseFindings, prompt, reviewerPermissions(s), {
    checklist: o.checklist,
  });
  if (!out) return false;
  s.reviews.push(out.findings);
  save(s);
  return true;
}

export async function feature(s: State) {
  const { meta } = markdown("recipes/feature.md");
  const attempts = Number(meta.attempts);
  const rounds = Number(meta.rounds);
  const { text, tasks } = s.plan!;
  while (s.task < tasks.length) {
    const job = `## Plan\n${text}\n\n## Your task\nTask ${s.task + 1} of ${tasks.length}: ${tasks[s.task]}\nDo only this task. Earlier tasks are done; later ones are for other Builders.`;
    if (!(await buildUntilGreen(s, { attempts, job }))) return;
    s.task++;
    if (s.task === tasks.length) s.phase = "review";
    save(s);
  }
  await reviewLoop(s, {
    attempts,
    rounds,
    checklist: "spec",
    forReviewer: () => `## Plan\n${text}`,
    forBuilder: `## Plan\n${text}\n\n## Your job: fix these review findings\nAll tasks are done. A reviewer found these; fix all of them.`,
  });
}

/** Reviewer and Builder in turn until nothing blocking is left, then the pull request. */
export async function reviewLoop(s: State, o: Reviewing) {
  const { attempts, rounds } = o;
  for (;;) {
    if (s.reviews.length === s.fixed) {
      if (!(await hasChanges(s))) return void block(s, "The Builders changed nothing.");
      await between(s);
      if (!(await review(s, o))) return;
      continue;
    }
    let blocking = s.reviews.at(-1)!.filter((f) => f.blocking);
    if (!blocking.length) {
      // A clean review: now the app. What it finds joins this round.
      if (!(await verify(s))) return;
      blocking = s.reviews.at(-1)!.filter((f) => f.blocking);
      if (!blocking.length) break;
    }
    const names = (list: typeof blocking) => list.map((f) => `${f.id} ${f.title}`).join("; ");
    const counted = s.reviews.slice(s.roundsFrom ?? 0);
    if (counted.length >= rounds) return stuck(s, `Still blocking after ${rounds} review rounds: ${names(blocking)}`);
    const repeated = blocking.filter((f) => counted.filter((r) => r.some((x) => x.id === f.id)).length >= 3);
    if (repeated.length) return stuck(s, `The same finding was blocking in 3 reviews: ${names(repeated)}`);
    const job = [o.forBuilder, listFindings(blocking), appHelp(s, blocking)].filter(Boolean).join("\n\n");
    if (!(await buildUntilGreen(s, { attempts, job, level: "strong" }))) return;
    s.fixed++;
    s.phase = "review";
    save(s);
  }
  s.phase = "handover";
  save(s);
  await handover(s);
}
