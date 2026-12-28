// The cleanup recipe.
import { expect, test } from "bun:test";

import { parseRemovals } from "../src/agents/parse.ts";
import { REMOVALS } from "./fake.ts";

test("the removals format", () => {
  expect(parseRemovals(REMOVALS)).toEqual({
    text: REMOVALS.trim(),
    remove: "- old.txt: nothing reads it. Tests: missing",
    unsure: "None",
  });
  const none = REMOVALS.replace("- Expect feature.txt to stay as it is.", "none: check.ts covers it.");
  expect(parseRemovals(none)).toMatchObject({ noTests: "check.ts covers it." });
  const two = REMOVALS.replace("Tests: missing", "Tests: missing\n- src/a.ts:12: a second copy of b.\n  Tests: a.test");
  expect(parseRemovals(two)).toHaveProperty("remove");
  expect(parseRemovals("Nothing to remove: read src; all of it is used.")).toEqual({
    nothing: "read src; all of it is used.",
  });
  const bad = [
    "",
    "nothing to remove:",
    "Here is the list.\n" + REMOVALS,
    REMOVALS.split("## Missing tests")[0]!,
    REMOVALS.replace("## Unsure", "## Maybe"),
    REMOVALS + "\n## More\nNone\n",
    "## Unsure\nNone\n\n" + REMOVALS.replace("## Unsure\nNone\n\n", ""),
    REMOVALS.replace("None", ""),
    REMOVALS.replace("- old.txt: nothing reads it. Tests: missing", "None"),
    REMOVALS.replace("- old.txt", "These:\n- old.txt"),
    REMOVALS.replace("old.txt: nothing reads it.", "old.txt"),
    REMOVALS.replace("nothing reads it. ", ""),
    REMOVALS.replace(" Tests: missing", ""),
    REMOVALS.replace("Tests: missing", "Tests:"),
    REMOVALS.replace("- Expect feature.txt to stay as it is.", "none:"),
    REMOVALS.replace("- Expect feature.txt to stay as it is.", "Some tests."),
  ];
  for (const text of bad) expect([text, "error" in parseRemovals(text)]).toEqual([text, true]);
});
