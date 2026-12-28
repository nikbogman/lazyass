// The bugfix recipe: an Explorer finds the cause, a Builder writes a failing test and then the fix, then review.
import { explorerPermissions, markdown, offLimits, produce } from "./agents.ts";
import { buildUntilGreen, commands, runBuilder } from "./build.ts";
import { reviewLoop } from "./feature.ts";
import { branchOf, discardNoise, git, hasChanges } from "./git.ts";
import { block, stuck } from "./handover.ts";
import { parseCause } from "./parse.ts";
import { save, type State, worktreeDir } from "./state.ts";
import { between, said } from "./steer.ts";
import { visibleAsk } from "./verify.ts";

/** False: the feature has ended. */
async function findCause(s: State): Promise<boolean> {
  await between(s);
  s.phase = "cause";
  save(s);
  const prompt = [
    `## Request (the user's exact words)\n${s.request}`,
    s.context && `## Context from the chat (not the user's words)\n${s.context}`,
    said(s),
    `## Spec\n${s.spec}`,
    `## Check commands\n${s.config.check.join("\n")}`,
    `## Off limits\n${offLimits(s).join("\n")}`,
    visibleAsk(s, "last, after ## Shared by"),
  ]
    .filter(Boolean)
    .join("\n\n");
  const out = await produce(
    s,
    "explorer",
    "cause.md",
    (text) => parseCause(text, !!s.config.verify),
    prompt,
    explorerPermissions(s),
  );
  if (!out) return false;
  if ("notFound" in out) return block(s, `not found: ${out.notFound}`);
  s.cause = out;
  save(s);
  return true;
}

/** A test counts when the checks, which passed before, fail with it. False: the feature has ended. */
async function failingTest(s: State, attempts: number, cause: string): Promise<boolean> {
  const check = async () => {
    s.phase = "check"; // a run killed here drops what the checks left behind
    save(s);
    const failure = await commands(s, s.config.check);
    await discardNoise(s);
    return failure;
  };
  if (!s.checkedBase) {
    const failure = await check();
    if (failure)
      return block(
        s,
        `The checks already fail on the untouched code, so a failing test would prove nothing.\n${failure}`,
      );
    s.checkedBase = true;
  }
  const job = `${cause}\n\n## Your job: write only a failing test\nWrite a test that shows this bug, and commit it. Don't fix the bug and don't change other code.\nThe checks pass now. Here they must fail with your test, because of the bug: not because it doesn't compile or typecheck.`;
  while (s.attempts < attempts) {
    if (!s.attempts) await between(s);
    s.phase = "build";
    s.green = false;
    save(s);
    const retry = s.attempts
      ? "## The last attempt\nThe checks still passed, so there was no test that shows the bug."
      : undefined;
    if (!(await runBuilder(s, { job, retry }))) return false;
    const output = await check();
    if (output && (await hasChanges(s))) {
      const sha = (await git(worktreeDir(s.name), ["rev-parse", `refs/heads/${branchOf(s.name)}`])).trim();
      const files = (await git(worktreeDir(s.name), ["diff", "-z", "--name-only", "--no-renames", s.baseSha, sha]))
        .split("\0")
        .filter(Boolean);
      s.test = { sha, files, output };
      s.attempts = 0;
      save(s);
      return true;
    }
    s.green = !output;
    s.attempts++;
    save(s);
  }
  await stuck(s, `The checks still don't fail after ${attempts} attempts at a test, so nothing shows the bug.`);
  return false;
}

/** The files of the failing test that were changed or deleted since it was seen failing. */
function testChanges(s: State): string {
  if (!s.test) return "";
  const args = [
    "git",
    "--literal-pathspecs",
    "-c",
    "core.quotePath=false",
    "diff",
    "--name-status",
    "--no-renames",
    s.test.sha,
    `refs/heads/${branchOf(s.name)}`,
    "--",
    ...s.test.files,
  ];
  return Bun.spawnSync(args, { cwd: worktreeDir(s.name), windowsHide: true })
    .stdout.toString()
    .trim();
}

const testFiles = (s: State) => s.test!.files.map((f) => `\`${f}\``).join(", ");

export async function bugfix(s: State) {
  const { meta } = markdown("recipes/bugfix.md");
  const attempts = Number(meta.attempts);
  if (!s.cause && !(await findCause(s))) return;
  const { text, noTest } = s.cause!;
  const cause = `## Cause\n${text}`;
  if (!noTest && !s.test && !(await failingTest(s, attempts, cause))) return;
  // The check output stays between local agents: it may print secrets.
  const test = s.test
    ? `A test that shows the bug is committed, in ${testFiles(s)}. Don't weaken or delete it. When it was written the checks failed like this (don't copy this into your notes):\n${s.test.output}`
    : `There is no automated test: ${noTest}`;
  if (!s.task) {
    const job = `${cause}\n\n## Your job: fix the bug\nFix the cause where every place that shares it goes through, not the symptom.\n${test}`;
    if (!(await buildUntilGreen(s, { attempts, job, mustChange: true }))) return;
    s.task = 1;
    s.phase = "review";
    save(s);
  }
  await reviewLoop(s, {
    attempts,
    rounds: Number(meta.rounds),
    checklist: "behaviour",
    forReviewer: () => {
      if (!s.test) return `${cause}\n\n## Test\n${test}`;
      const changed = testChanges(s);
      return [
        cause,
        `## The failing test\nWritten before the fix, in ${testFiles(s)}. The checks then failed with the output below. Did they fail for the right reason? Don't quote the output in your findings.\n${s.test.output}`,
        changed && `## The test was changed after that\nJudge whether it was weakened.\n${changed}`,
      ]
        .filter(Boolean)
        .join("\n\n");
    },
    forBuilder: `${cause}\n\n${test}\n\n## Your job: fix these review findings\nThe bug is fixed and the checks pass. A reviewer found these; fix all of them.`,
  });
}

/** For the pull request. Never the check output. */
export function bugSections(s: State): string[] {
  if (!s.cause) return [];
  const changed = testChanges(s);
  const test = s.cause.noTest
    ? `No automated test: ${s.cause.noTest}`
    : !s.test
      ? "No failing test was written."
      : `A test was added and failed before the fix: ${testFiles(s)}.` +
        (changed ? `\nIt was changed or deleted after that:\n${changed.replace(/^/gm, "- ")}` : "");
  return [`## Cause\n${s.cause.summary}`, `## Test\n${test}`];
}
