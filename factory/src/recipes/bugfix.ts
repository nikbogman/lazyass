// The bugfix recipe: an Explorer finds the cause, a Builder writes a failing test and then the fix, then review.
import { AGENTS, markdown, produce } from "../agents/agents.ts";
import {
  blocks,
  checksPart,
  contextPart,
  offLimitsPart,
  requestPart,
  said,
  specPart,
  visibleAsk,
} from "../agents/prompt.ts";
import { branchOf, discardNoise, git, hasChanges, headOf, zlist } from "../git.ts";
import { block, stuck } from "../run/end.ts";
import { between } from "../run/steer.ts";
import { type Cause, type FailingTest, save, type State, update, worktreeDir } from "../state.ts";
import { buildUntilGreen, commands, runBuilder } from "./build.ts";
import { reviewLoop } from "./feature.ts";

async function findCause(s: State): Promise<Cause> {
  await between(s);
  update(s, { phase: "cause" });
  const prompt = blocks(
    requestPart(s),
    contextPart(s),
    said(s),
    specPart(s),
    checksPart(s),
    offLimitsPart(s),
    visibleAsk(s, "last, after ## Shared by"),
  );
  const out = await produce(s, AGENTS.explorer, prompt);
  if ("notFound" in out) block(s, `not found: ${out.notFound}`);
  update(s, { cause: out });
  return out;
}

/** A test counts when the checks, which passed before, fail with it. */
async function failingTest(s: State, attempts: number, cause: string) {
  const check = async () => {
    update(s, { phase: "check" }); // a run killed here drops what the checks left behind
    const failure = await commands(s, s.config.check);
    await discardNoise(s);
    return failure;
  };
  if (!s.checkedBase) {
    const failure = await check();
    if (failure)
      block(s, `The checks already fail on the untouched code, so a failing test would prove nothing.\n${failure}`);
    s.checkedBase = true;
  }
  const job = `${cause}\n\n## Your job: write only a failing test\nWrite a test that shows this bug, and commit it. Don't fix the bug and don't change other code.\nThe checks pass now. Here they must fail with your test, because of the bug: not because it doesn't compile or typecheck.`;
  while (s.attempts < attempts) {
    if (!s.attempts) await between(s);
    update(s, { phase: "build", green: false });
    const retry = s.attempts
      ? "## The last attempt\nThe checks still passed, so there was no test that shows the bug."
      : undefined;
    await runBuilder(s, { job, retry });
    const output = await check();
    if (output && (await hasChanges(s))) {
      const sha = await headOf(s);
      const files = zlist(
        await git(worktreeDir(s.name), ["diff", "-z", "--name-only", "--no-renames", s.baseSha, sha]),
      );
      update(s, { test: { sha, files, output }, attempts: 0 });
      return;
    }
    s.green = !output;
    s.attempts++;
    save(s);
  }
  await stuck(s, `The checks still don't fail after ${attempts} attempts at a test, so nothing shows the bug.`);
}

/** The files of the failing test that were changed or deleted since it was seen failing. */
async function testChanges(s: State): Promise<string> {
  if (!s.test) return "";
  const args = [
    "--literal-pathspecs",
    "diff",
    "--name-status",
    "--no-renames",
    s.test.sha,
    `refs/heads/${branchOf(s.name)}`,
    "--",
    ...s.test.files,
  ];
  return (await git(worktreeDir(s.name), args)).trim();
}

const testFiles = (test: FailingTest) => test.files.map((f) => `\`${f}\``).join(", ");

export async function bugfix(s: State) {
  const { meta } = markdown("recipes/bugfix.md");
  const attempts = Number(meta.attempts);
  const { text, noTest } = s.cause ?? (await findCause(s));
  const cause = `## Cause\n${text}`;
  if (!noTest && !s.test) await failingTest(s, attempts, cause);
  // The check output stays between local agents: it may print secrets.
  const test = s.test
    ? `A test that shows the bug is committed, in ${testFiles(s.test)}. Don't weaken or delete it. When it was written the checks failed like this (don't copy this into your notes):\n${s.test.output}`
    : `There is no automated test: ${noTest}`;
  if (!s.task) {
    const job = `${cause}\n\n## Your job: fix the bug\nFix the cause where every place that shares it goes through, not the symptom.\n${test}`;
    await buildUntilGreen(s, { attempts, job, mustChange: true });
    update(s, { task: 1, phase: "review" });
  }
  await reviewLoop(s, {
    attempts,
    rounds: Number(meta.rounds),
    checklist: "behaviour",
    forReviewer: async () => {
      if (!s.test) return `${cause}\n\n## Test\n${test}`;
      const changed = await testChanges(s);
      return blocks(
        cause,
        `## The failing test\nWritten before the fix, in ${testFiles(s.test)}. The checks then failed with the output below. Did they fail for the right reason? Don't quote the output in your findings.\n${s.test.output}`,
        changed && `## The test was changed after that\nJudge whether it was weakened.\n${changed}`,
      );
    },
    forBuilder: `${cause}\n\n${test}\n\n## Your job: fix these review findings\nThe bug is fixed and the checks pass. A reviewer found these; fix all of them.`,
  });
}

/** For the pull request. Never the check output. */
export async function bugSections(s: State): Promise<string[]> {
  if (!s.cause) return [];
  const changed = await testChanges(s);
  const test = s.cause.noTest
    ? `No automated test: ${s.cause.noTest}`
    : !s.test
      ? "No failing test was written."
      : `A test was added and failed before the fix: ${testFiles(s.test)}.` +
        (changed ? `\nIt was changed or deleted after that:\n${changed.replace(/^/gm, "- ")}` : "");
  return [`## Cause\n${s.cause.summary}`, `## Test\n${test}`];
}
