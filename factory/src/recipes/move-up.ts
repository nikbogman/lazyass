// Moving up: a quick whose Builder finds it too big continues as a feature.
import { existsSync, lstatSync, readFileSync, rmSync, writeFileSync } from "node:fs";

import { stateFile } from "../agents/agents.ts";
import { parseBigger, withRecipe } from "../agents/parse.ts";
import { blocks } from "../agents/prompt.ts";
import { changedFiles } from "../branch.ts";
import { Redirect, stuck } from "../run/end.ts";
import { type State, update } from "../state.ts";

const REPORT = "bigger.md";

/** Before a Builder that may move up, so an old report doesn't count as its own. */
export const dropReport = (s: State) => rmSync(stateFile(s, REPORT), { recursive: true, force: true });

export const rejectedReport = (s: State) => s.rejected && `## Your last ${REPORT} was rejected\n${s.rejected}`;

/**
 * After the Builder. A report moves the feature up and takes the recipe from the top.
 * True: the report was refused, and a fresh Builder gets one more go.
 */
export async function moveUp(s: State): Promise<boolean> {
  const path = stateFile(s, REPORT);
  if (!existsSync(path)) {
    s.rejected = undefined;
    return false;
  }
  const out = parseBigger(lstatSync(path).isFile() ? readFileSync(path, "utf8") : "");
  if ("error" in out) {
    if (s.rejected) await stuck(s, `The Builder's ${REPORT} was rejected twice. ${out.error}`);
    update(s, { rejected: out.error });
    return true;
  }
  const why = `feature: moved up from quick: ${out.why}`;
  const spec = withRecipe(s.spec!, why);
  writeFileSync(stateFile(s, "spec.md"), spec);
  // One write: a run killed right after it resumes as a feature.
  update(s, {
    recipe: "feature",
    why,
    spec,
    movedUp: out.why,
    phase: "plan",
    attempts: 0,
    lastFailure: undefined,
    rejected: undefined,
    green: false,
  });
  throw new Redirect();
}

/** For the Planner of a feature that started as a quick. */
export async function movedUpSoFar(s: State) {
  if (!s.movedUp) return;
  return blocks(
    `## Work done before moving up\nThis started as a quick. Its Builder found it too big for one: ${s.movedUp}\nAny commits so far are on the branch, and the checks may fail now. The Builder's notes are in \`.lazyass/progress.md\`.`,
    `### Files changed on the branch so far\n${(await changedFiles(s)) || "None."}`,
  );
}
