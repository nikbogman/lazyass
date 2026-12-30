// The review loop that every recipe but quick ends with.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { produce } from "../agents/agents.ts";
import { stateFile } from "../agents/files.ts";
import { blocks, listFindings, mapNote, requestPart, said, specPart } from "../agents/prompt.ts";
import { AGENTS } from "../agents/roles.ts";
import { appHelp, verify } from "../app-checks/verify.ts";
import { branchOf, hasChanges } from "../branch.ts";
import { git } from "../git.ts";
import { worktreeDir } from "../paths.ts";
import { block, stuck } from "../run/end.ts";
import { between } from "../run/steer.ts";
import { save, type State, update } from "../state.ts";
import { buildUntilGreen } from "./build.ts";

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
