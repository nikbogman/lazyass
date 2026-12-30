// Updating a finished piece of work from main: one look, a merge if it matters, and what that takes to make good.
// `State.updating` is set from the merge until it is finished or undone.
import { existsSync, lstatSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { markdown, read } from "../agents/files.ts";
import { planPaths } from "../agents/parse.ts";
import { blocks } from "../agents/prompt.ts";
import {
  branchOf,
  changesSince,
  describe,
  discardNoise,
  filesBetween,
  forbidden,
  hasChanges,
  headOf,
} from "../branch.ts";
import { messageOf } from "../errors.ts";
import { git, isAncestor, mergeTree, zlist } from "../git.ts";
import { featureDir, worktreeDir } from "../paths.ts";
import { covers } from "../patterns.ts";
import { bugfixReviewing } from "../recipes/bugfix.ts";
import { buildUntilGreen, runChecks } from "../recipes/build.ts";
import { cleanupReviewing } from "../recipes/cleanup.ts";
import { featureReviewing } from "../recipes/feature.ts";
import { type Reviewing, reviewLoop } from "../recipes/review.ts";
import { baseName, log, recipeOf, save, type State, update } from "../state.ts";
import { baseFor } from "./base.ts";
import { Halt, Redirect, undoUpdate } from "./end.ts";
import { pullRequest } from "./pull-request.ts";
import { prepare } from "./setup.ts";
import { between, finish } from "./steer.ts";

type Updating = NonNullable<State["updating"]>;

/**
 * Why the branch has to be updated from the commit `main`: nothing if it has all of it already,
 * an empty list if nothing that happened there matters to it. `base` is the branch that `main` is the commit of,
 * which the state may not have yet.
 */
export async function reasonsToUpdate(s: State, main: string, base: string): Promise<string[] | undefined> {
  const wt = worktreeDir(s.name);
  const before = await headOf(s);
  if (await isAncestor(wt, main, before)) return;
  const fork = (await git(wt, ["merge-base", before, main])).trim();
  const ours = new Set(await filesBetween(s, fork, before));
  const theirs = await filesBetween(s, fork, main);
  const depends = s.plan ? planPaths(s.plan.text).depends : [];
  const both = theirs.filter((p) => ours.has(p));
  const needed = theirs.filter((p) => depends.some((entry) => covers(entry, p)));
  const { conflicted } = await mergeTree(wt, before, main);
  return [
    conflicted.length && `merging conflicts in ${conflicted.join(", ")}`,
    both.length && `both sides changed ${both.join(", ")}`,
    needed.length && `${baseName({ from: s.from, base })} changed what the plan depends on: ${needed.join(", ")}`,
  ].filter((reason) => typeof reason === "string");
}

/** The fresh default branch. Two runs may fetch at the same time, so it is tried again. */
async function fetchMain(s: State) {
  for (let tries = 1; ; tries++) {
    try {
      return await baseFor(s);
    } catch (e) {
      if (tries === 3) {
        const reason = `Handover failed: ${messageOf(e)}\nThe work is on branch ${branchOf(s.name)}. Fix the problem, then: lazyass resume ${s.name}`;
        update(s, { status: "stuck", reason });
        throw new Halt();
      }
      await Bun.sleep(1000 * tries);
    }
  }
}

/** Whether a push still goes to the open pull request. If `gh` can't tell, the handover will say what is wrong. */
async function stillOpen(s: State) {
  try {
    return (await pullRequest(s.project, s.prUrl!)).state === "OPEN";
  } catch (e) {
    console.error(e);
    return true;
  }
}

/** `lazyass update` has nothing to do after all: the feature ends as it was, and nothing is published. */
async function endAsBefore(s: State): Promise<never> {
  const prUrl = s.prUrl!;
  await finish(s, () => (s.blocked ? { status: "stuck", reason: s.blocked } : { status: "done", prUrl }));
  throw new Halt();
}

/** The base is another branch now, and nothing has to be merged: only the pull request has to follow. */
function retarget(s: State, base: string, baseSha: string) {
  for (const file of ["pr.md", "pr.md.title"]) rmSync(join(featureDir(s.name), file), { force: true });
  const failed = s.updateFailed ? { updateFailed: undefined, blocked: undefined } : {};
  update(s, { base, baseSha, ...failed });
}

/** Looks at main once and, if it matters, merges it into the branch. `lookedUp` hears what the base is now. */
async function merge(s: State, lookedUp: (name: string) => void) {
  await between(s);
  // It may have waited in the queue since the command looked.
  if (s.onlyUpdate && !(await stillOpen(s))) await endAsBefore(s);
  const main = await fetchMain(s);
  lookedUp(baseName({ from: s.from, base: main.base }));
  const found = await reasonsToUpdate(s, main.baseSha, main.base);
  const reasons = main.must ? [main.must, ...(found ?? [])] : found;
  if (!reasons?.length) {
    if (s.from && main.base !== s.base) return retarget(s, main.base, main.on ?? s.baseSha);
    if (s.onlyUpdate) await endAsBefore(s);
    return;
  }
  log(s.name, { update: reasons, main: main.baseSha });

  const wt = worktreeDir(s.name);
  const before = await headOf(s);
  const { tree, conflicted } = await mergeTree(wt, before, main.baseSha);
  const commit = await mergeCommit(s, tree, before, main.baseSha, main.base);
  // Main's own edits of a test are no weakening of it: what was unchanged counts from the merge on.
  const moved = async <T extends { sha: string; files: string[] }>(tests: T | undefined) => {
    if (!tests || conflicted.length || (await changesSince(s, tests.sha, tests.files))) return tests;
    return { ...tests, sha: commit };
  };
  const { base, baseSha, reviews, fixed, roundsFrom, app, test, addedTests } = s;
  const updating: Updating = {
    before,
    main: main.baseSha,
    merge: commit,
    conflicted,
    reviewing: false,
    progress: read(s, "progress.md"),
    base,
    baseSha,
    reviews: [...reviews],
    fixed,
    roundsFrom,
    app,
    test,
    addedTests,
  };
  // Saved before the branch moves: continuing moves it, wherever the run was stopped.
  update(s, {
    updating,
    base: main.base,
    baseSha: main.baseSha,
    test: await moved(test),
    addedTests: await moved(addedTests),
    green: false,
    attempts: 0,
    lastFailure: undefined,
    rejected: undefined,
  });
}

/** A commit of `tree` that merges `main` into the branch at `before`. The branch stays where it is. */
async function mergeCommit(s: State, tree: string, before: string, main: string, base: string) {
  const message = `Merge ${base} into ${branchOf(s.name)}`;
  const args = ["commit-tree", tree, "-p", before, "-p", main, "-m", message];
  return (await git(worktreeDir(s.name), args)).trim();
}

/**
 * Puts the branch on the merge commit, unless it is there or beyond already.
 * If an undo was killed halfway, the Builders' commits after the merge are lost, so what was saved about them goes too.
 */
async function moveBranch(s: State, u: Updating) {
  const wt = worktreeDir(s.name);
  if (!(await isAncestor(wt, u.merge, `refs/heads/${branchOf(s.name)}`))) {
    // Conflicts that a Builder resolved are in the merge commit itself, and that code passed the checks.
    const tree = (await git(wt, ["rev-parse", `${u.merge}^{tree}`])).trim();
    const resolved = u.conflicted.length > 0 && tree !== (await mergeTree(wt, u.before, u.main)).tree;
    if (!resolved) writeFileSync(join(wt, ".lazyass", "progress.md"), u.progress);
    // Saved before the reset, or a kill in between would leave the old state with the branch moved.
    update(s, {
      updating: { ...u, reviewing: false },
      reviews: [...u.reviews],
      fixed: u.fixed,
      roundsFrom: u.roundsFrom,
      app: u.app,
      green: resolved,
      attempts: 0,
      lastFailure: undefined,
      rejected: undefined,
    });
    await git(wt, ["reset", "--quiet", "--hard", u.merge]);
  }
  // What main now tracks is no longer a file of ours, or later commits would leave it out.
  const tracked = new Set(zlist(await git(wt, ["ls-files", "-z"])));
  s.copied = s.copied.filter((p) => !tracked.has(p));
  s.setupFiles = s.setupFiles.filter((p) => !tracked.has(p));
  save(s);
}

/** What has to hold before the checks. Returns what failed, or nothing. */
async function ready(s: State, { before, main, conflicted }: Updating): Promise<string | undefined> {
  update(s, { phase: "check" }); // a run killed here drops what setup left behind
  // The checks may pass with markers in a document.
  const isMarker = (line: string) => line.startsWith(`<<<<<<< ${before}`) || line.startsWith(`>>>>>>> ${main}`);
  const marked = conflicted.filter((path) => {
    const file = join(worktreeDir(s.name), path);
    if (!existsSync(file) || !lstatSync(file).isFile()) return false;
    return readFileSync(file, "utf8").split("\n").some(isMarker);
  });
  if (marked.length) return `Conflict markers are left in: ${marked.join(", ")}`;
  const broken = await prepare(s);
  save(s);
  if (!broken) return;
  await discardNoise(s);
  return `Setup failed. ${broken}`;
}

/** Until the merged code passes: a Builder for conflicts, and one if the checks fail. */
async function repair(s: State, u: Updating) {
  const hook = () => ready(s, u);
  if (!u.conflicted.length && !s.attempts) {
    const failure = (await hook()) ?? (await runChecks(s));
    update(s, { lastFailure: failure, green: !failure });
    if (!failure) return;
  }
  const attempts = Number(markdown(`recipes/${recipeOf(s)}.md`).meta.attempts);
  const plan = s.plan && `## Plan\n${s.plan.text}`;
  const job = u.conflicted.length
    ? blocks(
        plan,
        `## Your job: resolve the conflicts with ${baseName(s)}\nThe work of this feature is done, but \`${s.base}\` moved, and merging it conflicts. The merge commit is made already, with conflict markers. Resolve every conflict so that the intent of both sides is kept: what ${s.base} changed and what this feature does. \`git log -p ${u.main}..${u.before}\` shows what the feature did, \`git log -p ${u.before}..${u.main}\` what ${s.base} did. Leave no conflict marker in any file, and commit.`,
        `### Conflicted files\n${u.conflicted.join("\n")}`,
        `### What git said\n${(await mergeTree(worktreeDir(s.name), u.before, u.main)).messages}`,
      )
    : blocks(
        plan,
        `## Your job: repair the code after the merge\nThe work of this feature is done. \`${s.base}\` moved and was merged into it without conflicts, but the merged code fails. Repair it so that both what ${s.base} changed and what this feature does work. \`git log -p ${u.before}..${u.main}\` shows what ${s.base} did.`,
      );
  await buildUntilGreen(s, { attempts, job, level: "strong", beforeChecks: hook });
  save(s);
}

/** How the recipe reviews, or nothing: `quick` has no review. */
function reviewing(s: State): Reviewing | undefined {
  if (recipeOf(s) === "quick") return;
  if (s.plan) return featureReviewing(s);
  return s.recipe === "bugfix" ? bugfixReviewing(s) : cleanupReviewing(s);
}

async function reviewMerge(s: State, u: Updating) {
  const settings = reviewing(s);
  if (!settings || !(u.reviewing || u.conflicted.length || (await hasChanges(s, u.merge)))) return;
  if (!u.reviewing) {
    const rounds = s.reviews.length;
    update(s, { updating: { ...u, reviewing: true }, fixed: rounds, roundsFrom: rounds });
  }
  const files = u.conflicted.length ? `These files conflicted:\n${u.conflicted.join("\n")}` : "No file conflicted.";
  const name = baseName(s);
  const merged = `## ${name === "main" ? "Main" : name} was just merged\n\`${s.base}\` moved and was merged into this feature. ${files}`;
  await reviewLoop(s, { ...settings, forReviewer: async () => blocks(await settings.forReviewer(), merged) });
}

/** Goes on with a merge until it is finished, wherever it was stopped. */
async function complete(s: State) {
  await moveBranch(s, s.updating!);
  let u = s.updating!;
  if (!u.reviewing) {
    if (!s.green) await repair(s, u);
    // One clean merge commit in place of the one with markers and the Builders' work on it, so none is pushed.
    if (u.conflicted.length && (await headOf(s)) !== u.merge) {
      const tree = (await git(worktreeDir(s.name), ["rev-parse", "HEAD^{tree}"])).trim();
      u = { ...u, merge: await mergeCommit(s, tree, u.before, u.main, s.base) };
      update(s, { updating: u });
      await git(worktreeDir(s.name), ["reset", "--quiet", "--hard", u.merge]);
    }
  }
  await reviewMerge(s, u);

  const bad = await forbidden(s);
  if (bad.size) throw new Error(`Forbidden files on the branch: ${describe(bad)}. Nothing was pushed.`);
  // A Builder may have taken long. A push after a merge or a close would open a second pull request.
  if (s.onlyUpdate && !(await stillOpen(s))) {
    update(s, { phase: "update" }); // killed after the undo, this looks again and doesn't build
    await undoUpdate(s);
    await endAsBefore(s);
  }
  // What a Builder changed, compared with what git merged by itself.
  const builder = await hasChanges(s, (await mergeTree(worktreeDir(s.name), u.before, u.main)).tree);
  for (const file of ["pr.md", "pr.md.title"]) rmSync(join(featureDir(s.name), file), { force: true });
  // The report of the app check stays with the merged code, if that is the code it was made of plus main.
  const movedApp = !builder && s.app?.sha === u.before ? await headOf(s) : undefined;
  update(s, {
    app: movedApp && s.app ? { ...s.app, sha: movedApp } : s.app,
    updated: { main: u.main, base: s.base, builder, movedApp },
    phase: "handover",
    green: true,
    updating: undefined,
    updateFailed: undefined,
    onlyUpdate: undefined,
    blocked: undefined,
  });
}

/** `lazyass update` found it can't: stuck with the reason, and nothing is published. */
export async function endFailedUpdate(s: State) {
  await finish(s, () => ({ status: "stuck", reason: s.blocked ?? `The update from ${baseName(s)} failed.` }));
  throw new Halt();
}

/** Brings the work up to date with main if that matters. Afterwards the handover is next, also after a failure. */
export async function updateFromMain(s: State) {
  let lookedUp: string | undefined;
  try {
    if (!s.updating) await merge(s, (name) => (lookedUp = name));
    if (s.updating) await complete(s);
    else update(s, { phase: "handover", onlyUpdate: undefined });
  } catch (e) {
    if (e instanceof Halt || e instanceof Redirect) throw e;
    console.error(e);
    // Taken before the undo, which puts the old base back.
    const name = lookedUp ?? baseName(s);
    try {
      const reason = `The update from ${name} failed and was undone: ${messageOf(e)}\nTo try it again: lazyass update ${s.name}`;
      await undoUpdate(s, { updateFailed: true, blocked: reason, phase: "handover" });
    } catch (undo) {
      // Resume goes on with the update from its merge commit.
      const reason = `The update from ${name} failed, and so did undoing it: ${messageOf(undo)}\nFix the problem, then: lazyass resume ${s.name}`;
      update(s, { status: "stuck", phase: "update", reason });
      throw new Halt();
    }
    if (s.onlyUpdate) await endFailedUpdate(s);
  }
}
