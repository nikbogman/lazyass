// The cleanup recipe: an Explorer lists what to remove, a Builder adds missing tests, another removes, then review.
import { produce } from "../agents/agents.ts";
import { markdown } from "../agents/files.ts";
import { blocks, checksPart, contextPart, offLimitsPart, requestPart, said, specPart } from "../agents/prompt.ts";
import { AGENTS } from "../agents/roles.ts";
import { changesSince, filesBetween, hasChanges, headOf } from "../branch.ts";
import { block, stuck } from "../run/end.ts";
import { between } from "../run/steer.ts";
import { type State, update } from "../state.ts";
import { buildUntilGreen, checkUntouched } from "./build.ts";
import { type Reviewing, reviewLoop } from "./feature.ts";

async function listRemovals(s: State) {
  await between(s);
  update(s, { phase: "removals" });
  const prompt = blocks(requestPart(s), contextPart(s), said(s), specPart(s), checksPart(s), offLimitsPart(s));
  const out = await produce(s, AGENTS.explorerCleanup, prompt);
  if ("nothing" in out) block(s, `nothing to remove: ${out.nothing}`);
  const removals = { ...out, sha: await headOf(s) };
  update(s, { removals });
  return removals;
}

/** The tests added first that were changed or deleted since. */
const testChanges = async (s: State) => (s.addedTests ? changesSince(s, s.addedTests.sha, s.addedTests.files) : "");

const names = (files: string[]) => files.map((f) => `\`${f}\``).join(", ");

/** The list and the rules for removing it, as the agents are told. */
function listed(s: State) {
  const list = `## What the Explorer listed\n${s.removals?.text ?? ""}`;
  const keep = s.addedTests
    ? `The tests added first, in ${names(s.addedTests.files)}, hold the behaviour in place: don't weaken or delete them.`
    : undefined;
  const rules = blocks(
    "Behaviour must not change. What is under ## Unsure stays. A listed item that turns out to be used stays too: say so in a line of your progress notes.\nTests that cover only removed code may go with it.",
    keep,
  );
  return { list, rules };
}

export function cleanupReviewing(s: State): Reviewing {
  const { meta } = markdown("recipes/cleanup.md");
  const { list, rules } = listed(s);
  return {
    attempts: Number(meta.attempts),
    rounds: Number(meta.rounds),
    checklist: "cleanup",
    forReviewer: async () => {
      const changed = await testChanges(s);
      return blocks(
        list,
        s.addedTests
          ? `## Tests added first\nBefore anything was removed, commits changed these files: ${names(s.addedTests.files)}.`
          : `## Tests added first\nNone: ${s.removals?.noTests}`,
        changed && `## The tests were changed after that\nJudge whether they were weakened.\n${changed}`,
      );
    },
    forBuilder: `${list}\n\n${rules}\n\n## Your job: fix these review findings\nThe removal is done and the checks pass. A reviewer found these; fix all of them.`,
  };
}

export async function cleanup(s: State) {
  const attempts = Number(markdown("recipes/cleanup.md").meta.attempts);
  // Before the Explorer, so that no agent runs for nothing.
  await checkUntouched(s, "so unchanged behaviour couldn't be shown");
  const removals = s.removals ?? (await listRemovals(s));
  const { list } = listed(s);

  if (!removals.noTests && !s.addedTests) {
    const job = `${list}\n\n## Your job: write only the missing tests\nWrite the tests listed under ## Missing tests, and commit them. Change no other code and remove nothing. The checks must pass with them: they hold the behaviour in place while code is removed.`;
    await buildUntilGreen(s, { attempts, job, mustChange: true });
    const sha = await headOf(s);
    update(s, { addedTests: { sha, files: await filesBetween(s, removals.sha, sha) } });
  }

  if (!s.task) {
    const { rules } = listed(s); // with the tests just added
    const job = `${list}\n\n## Your job: remove what is listed\nRemove what is under ## Remove, and only what that leaves unused.\n${rules}`;
    await buildUntilGreen(s, { attempts, job });
    // Against the base, added tests would count as a change.
    if (!(await hasChanges(s, s.addedTests?.sha ?? removals.sha)))
      await stuck(s, "The Builder removed nothing that was listed.");
    update(s, { task: 1, phase: "review" });
  }

  await reviewLoop(s, cleanupReviewing(s));
}

/** For the pull request. Never the check output. */
export async function cleanupSections(s: State): Promise<string[]> {
  if (!s.removals) return [];
  const changed = await testChanges(s);
  const tests = s.removals.noTests
    ? `None were added: ${s.removals.noTests}`
    : !s.addedTests
      ? "The missing tests were not finished."
      : `Added before anything was removed: ${names(s.addedTests.files)}.` +
        (changed ? `\nChanged or deleted after that:\n${changed.replace(/^/gm, "- ")}` : "\nNot changed after that.");
  return [
    `## Listed for removal\n${s.removals.remove}`,
    `## Left in place as unsure\n${s.removals.unsure}`,
    `## Tests\n${tests}`,
  ];
}
