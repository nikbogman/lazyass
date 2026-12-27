// The feature recipe: Planner, a Builder per task, then Reviewer and Builder in a loop.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { markdown, offLimits, plannerPermissions, produce, reviewerPermissions, stateFile } from "./agents.ts";
import { buildUntilGreen } from "./build.ts";
import { branchOf, git, hasChanges } from "./git.ts";
import { block, handover, lastNotes, listFindings, stuck } from "./handover.ts";
import { parseFindings, parsePlan } from "./parse.ts";
import { save, type State, worktreeDir } from "./state.ts";

/** False: the feature has ended. Otherwise there is a plan, or the spec has to be written again. */
export async function plan(s: State): Promise<boolean> {
  s.phase = "plan";
  save(s);
  const prompt = [
    `## Request (the user's exact words)\n${s.request}`,
    s.context && `## Context from the chat (not the user's words)\n${s.context}`,
    `## Spec\n${s.spec}`,
    `## Check commands\n${s.config.check.join("\n")}`,
    `## Off limits\n${offLimits(s).join("\n")}`,
  ].filter(Boolean).join("\n\n");
  const out = await produce(s, "planner", "plan.md", parsePlan, prompt, plannerPermissions(s));
  if (!out) return false;
  if ("problem" in out) {
    if (s.specProblem) {
      await stuck(s, `The Planner rejected the corrected spec too: ${out.problem}`);
      return false;
    }
    rmSync(stateFile(s, "spec.md"), { force: true }); // or the Dispatcher step would keep it
    s.specProblem = out.problem;
    s.spec = undefined;
  } else s.plan = out;
  save(s);
  return true;
}

async function review(s: State): Promise<boolean> {
  s.phase = "review";
  save(s);
  const diff = await git(worktreeDir(s.name), ["diff", "--no-ext-diff", "--no-textconv", "--no-color", s.baseSha, `refs/heads/${branchOf(s.name)}`]);
  const patch = stateFile(s, "diff.patch");
  mkdirSync(dirname(patch), { recursive: true });
  rmSync(patch, { recursive: true, force: true }); // never write through a link
  writeFileSync(patch, diff);
  // Every blocking finding so far, so a fixed one that returns gets its old id.
  const blocking = [...new Map(s.reviews.flat().filter((f) => f.blocking).map((f) => [f.id, f])).values()];
  const notes = lastNotes(s);
  const prompt = [
    `## Request (the user's exact words)\n${s.request}`,
    `## Spec\n${s.spec}`,
    `## Plan\n${s.plan!.text}`,
    `## Checks\nThese pass on this code:\n${s.config.check.join("\n")}`,
    "## The change\n`.lazyass/diff.patch` is the whole diff of this feature. Read it, then the code around it.",
    blocking.length && `## Blocking findings of earlier rounds\n${listFindings(blocking)}`,
    notes.length && `## Notes of the last round\n${listFindings(notes)}`,
  ].filter(Boolean).join("\n\n");
  const out = await produce(s, "reviewer", "findings.md", parseFindings, prompt, reviewerPermissions(s), markdown("checklists/spec.md").body);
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
  for (;;) {
    if (s.reviews.length === s.fixed) {
      if (!(await hasChanges(s))) return void block(s, "The Builders changed nothing.");
      if (!(await review(s))) return;
      continue;
    }
    const blocking = s.reviews.at(-1)!.filter((f) => f.blocking);
    if (!blocking.length) break;
    const names = (list: typeof blocking) => list.map((f) => `${f.id} ${f.title}`).join("; ");
    if (s.reviews.length >= rounds) return stuck(s, `Still blocking after ${rounds} review rounds: ${names(blocking)}`);
    const repeated = blocking.filter((f) => s.reviews.filter((r) => r.some((x) => x.id === f.id)).length >= 3);
    if (repeated.length) return stuck(s, `The same finding was blocking in 3 reviews: ${names(repeated)}`);
    const job = `## Plan\n${text}\n\n## Your job: fix these review findings\nAll tasks are done. A reviewer found these; fix all of them.\n\n${listFindings(blocking)}`;
    if (!(await buildUntilGreen(s, { attempts, job, level: "strong" }))) return;
    s.fixed++;
    s.phase = "review";
    save(s);
  }
  s.phase = "handover";
  save(s);
  await handover(s);
}
