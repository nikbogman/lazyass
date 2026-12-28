// The feature recipe up to the last task: recipe choice, plan, one Builder per task.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";

import { parsePlan, planPaths } from "../src/agents/parse.ts";
import { PLAN } from "./fake.ts";
import { cleanup, sh, world } from "./helpers.ts";

setDefaultTimeout(120_000);
afterAll(cleanup);

const task1 = { write: { "feature.txt": "done" }, commit: true };
const task2 = {
  steps: [{ write: { "part.txt": "two" }, commit: true }, { write: { ".lazyass/progress.md": "- added part.txt" } }],
};
const agents = (w: ReturnType<typeof world>) => w.calls().map((c) => c.agent);

test("the plan format", () => {
  expect(parsePlan(PLAN)).toMatchObject({ tasks: ["Write the feature", "Add the second part"] });
  expect(
    parsePlan("# Plan\n\n" + PLAN.replace("Write part.txt.", "Write it:\n```md\n## Not a heading\n```")),
  ).toMatchObject({ tasks: { length: 2 } });
  // Only a bare fence, at least as long as the first, closes a block. Blocks in blocks work too.
  for (const block of [
    "```md\n```ts\n## Not a heading\n```  ",
    "````md\n```\n## Not a heading\n~~~~\n`````",
    "```md\n```ts\n## Not a heading\n```\n## Not one either\n```",
  ])
    expect(parsePlan(PLAN.replace("Write part.txt.", block))).toMatchObject({ tasks: { length: 2 } });
  expect(parsePlan("Spec problem: the list has no ratings.")).toEqual({ problem: "the list has no ratings." });
  const depends = (body: string) => PLAN.replace("## Depends on\nNone", `## Depends on\n${body}`);
  expect(parsePlan(depends("- `src/a list.ts`: called\n- lib/"))).toMatchObject({ tasks: { length: 2 } });
  expect(planPaths(depends("- `src/a list.ts`: called\n- .\\lib\\x.ts, imported"))).toEqual({
    files: ["feature.txt", "part.txt"],
    depends: ["src/a list.ts", "lib/x.ts"],
  });
  for (const none of ["None", "- None"]) expect(planPaths(depends(none)).depends).toEqual([]);
  // A plan saved by an earlier version has no such section.
  expect(planPaths(PLAN.replace("## Depends on\nNone\n\n", "")).depends).toEqual([]);
  const bad = [
    "",
    "Here is the plan.\n" + PLAN,
    PLAN.replace("## Files\n- feature.txt\n- part.txt\n", ""),
    PLAN.replace("## Depends on\nNone\n\n", ""),
    depends(""),
    depends("the helpers"),
    PLAN.replace("## Depends on\nNone\n\n", "") + "\n## Depends on\nNone\n",
    PLAN.replace("- feature.txt\n- part.txt", "the feature file"),
    PLAN.split("## Task 1")[0]!,
    PLAN.replace("Task 2:", "Task 3:"),
    PLAN.replace("Write part.txt.", ""),
    PLAN.replace("Write part.txt.", "```\nunclosed"),
    PLAN + "\n## Risks\nnone\n",
  ];
  for (const plan of bad) expect([plan, "error" in parsePlan(plan)]).toEqual([plan, true]);
});

describe.concurrent("feature", () => {
  test("request to pull request with two tasks", async () => {
    const w = world({ scenario: { dispatch: ["feature"], build: [task1, task2] } });

    const out = await w.feature("add both parts", ["--context", "we talked about stars"]);

    expect(out).toStartWith("[feat] done: https://github.example/pr/1");
    expect(out).toContain("Recipe: feature: it has two parts");
    expect(w.calls().map((c) => [c.agent, c.level, c.effort])).toEqual([
      ["dispatcher", "strong", "high"],
      ["planner", "strong", "medium"],
      ["builder", "standard", "medium"],
      ["builder", "standard", "medium"],
      ["reviewer", "strong", "high"],
    ]);
    const [dispatcher, planner, first, second, reviewer] = w.calls();
    for (const part of ["quick: for small", "feature: for work that needs a plan"])
      expect(dispatcher.prompt).toContain(part);
    for (const part of ["add both parts", "we talked about stars", "Add the feature", "bun check.ts", "secrets/**"])
      expect(planner.prompt).toContain(part);
    expect(first.prompt).toContain("Task 1 of 2: Write the feature");
    expect(first.prompt).toContain("## Task 2: Add the second part"); // the whole plan
    expect(second.prompt).toContain("Task 2 of 2: Add the second part");
    expect(second.prompt).not.toContain("Task 1 of 2");
    expect(reviewer.prompt).toContain("add both parts");
    expect(reviewer.prompt).toContain(".lazyass/diff.patch");
    expect(reviewer.prompt).not.toContain("added part.txt"); // the Builders' notes
    expect(reviewer.prompt).not.toContain("we talked about stars");
    expect(reviewer.instructions).toContain("Checklist: spec");

    expect(w.files(w.origin, "lazyass/feat")).toContain("part.txt");
    const [pr] = w.gh();
    expect(pr.args).not.toContain("--draft");
    for (const part of [
      "## Tasks\n1. Write the feature\n2. Add the second part",
      "## Review\n1 review round.",
      "All passed.",
      "- added part.txt",
    ])
      expect(pr.body).toContain(part);
    for (const part of ["## Notes from review", "## Remaining", "we talked about stars", "add both parts"])
      expect(pr.body).not.toContain(part);
  });

  test("new agents may only write their own file", async () => {
    const w = world({ scenario: { dispatch: ["feature"], build: [task1, task2] } });
    await w.feature();
    const [, planner, builder, , reviewer] = w.calls();
    for (const [agent, file] of [
      [planner, "plan.md"],
      [reviewer, "findings.md"],
    ]) {
      expect(agent.permissions.tools).toEqual(["Read", "Edit", "Write", "Glob", "Grep"]);
      expect(agent.permissions.allow).toEqual(["Read(./**)", `Edit(./.lazyass/${file})`]);
      for (const rule of ["Bash(git push:*)", "Read(./secrets/**)", "Edit(./lazyass.toml)"])
        expect(agent.permissions.deny).toContain(rule);
    }
    expect(reviewer.permissions.deny).toContain("Read(./.lazyass/progress.md)");
    for (const file of ["spec.md", "plan.md", "findings.md", "diff.patch"])
      expect(builder.permissions.deny).toContain(`Edit(./.lazyass/${file})`);
    expect(
      w
        .log()
        .filter((e) => e.agent)
        .map((e) => e.step),
    ).toEqual(["dispatch", "planning", "task 1/2", "task 2/2", "review, round 1"]);
  });

  test("--recipe forces the recipe over the Dispatcher's pick", async () => {
    const w = world({ scenario: { dispatch: ["ok", "feature"], build: [task1, task2] } });
    expect(await w.feature("add it", ["--recipe", "feature"])).toStartWith("[feat] done");
    const [first, second] = w.calls();
    expect(first.prompt).toContain("Use `feature`.");
    expect(second.prompt).toContain('## Recipe must be "feature"');
    expect(agents(w)).toContain("planner");

    const q = world({ scenario: { dispatch: ["feature", "feature"] } });
    expect(await q.feature("add it", ["--recipe", "quick"])).toContain('rejected twice. ## Recipe must be "quick"');
    expect((await q.cli(["start", "--recipe", "huge", "x"])).err).toContain('No recipe "huge"');
  });

  test("an invalid plan is retried once", async () => {
    const w = world({ scenario: { dispatch: ["feature"], plan: ["## Task 1: x\ny"], build: [task1] } });
    expect(await w.feature()).toStartWith("[feat] done");
    const [, , retry] = w.calls();
    expect(retry.prompt).toContain("It must start with ## Files");
  });

  test("an invalid plan twice is stuck", async () => {
    const w = world({ scenario: { dispatch: ["feature"], plan: ["nonsense", null] } });
    expect(await w.feature()).toContain(
      "[feat] stuck: The Planner's plan.md was rejected twice. `.lazyass/plan.md` is missing or empty.",
    );
    expect(agents(w)).toEqual(["dispatcher", "planner", "planner"]);
    expect(w.remoteBranch()).toBe("");
  });

  test("a spec problem goes back to the Dispatcher once", async () => {
    const w = world({
      scenario: { dispatch: ["feature", "feature"], plan: ["spec problem: there is no rating field"], build: [task1] },
    });
    expect(await w.feature()).toStartWith("[feat] done");
    expect(agents(w).slice(0, 4)).toEqual(["dispatcher", "planner", "dispatcher", "planner"]);
    expect(w.calls()[2].prompt).toContain("there is no rating field");
    expect(w.calls()[2].prompt).toContain("Use `feature`.");
  });

  test("a second spec problem is stuck with the explanation", async () => {
    const w = world({
      scenario: { dispatch: ["feature", "feature"], plan: ["spec problem: one", "spec problem: two"] },
    });
    expect(await w.feature()).toContain("[feat] stuck: The Planner rejected the corrected spec too: two");
    expect(agents(w)).toEqual(["dispatcher", "planner", "dispatcher", "planner"]);
    expect(w.gh()).toHaveLength(0);
  });

  test("a failing check retries only that task, at level strong", async () => {
    const w = world({
      scenario: { dispatch: ["feature"], build: [task1, { write: { "feature.txt": "broken" }, commit: true }, task1] },
    });
    expect(await w.feature()).toStartWith("[feat] done");
    const builders = w.calls().filter((c) => c.agent === "builder");
    expect(builders.map((c) => c.level)).toEqual(["standard", "standard", "strong"]);
    expect(builders.map((c) => /Task (\d) of 2/.exec(c.prompt)![1])).toEqual(["1", "2", "2"]);
    expect(builders[2].prompt).toContain("CHECK SAYS: not done");
    expect(
      w
        .log()
        .filter((e) => e.agent === "builder")
        .at(-1).step,
    ).toBe("task 2/2, attempt 2");
  });

  test("a task that never passes is a draft pull request", async () => {
    const bad = (n: number) => ({ write: { "feature.txt": `try ${n}` }, commit: true });
    const w = world({ scenario: { dispatch: ["feature"], build: [task1, bad(1), bad(2), bad(3)] } });
    expect(await w.feature()).toStartWith("[feat] stuck: Checks still fail after 3 attempts (task 2/2).");
    expect(w.gh()[0].args).toContain("--draft");
    expect(w.gh()[0].body).toContain("Not passing, or not finished.");
    expect(w.gh()[0].body).not.toContain("CHECK SAYS");
    expect(sh(w.origin, "git", "show", "lazyass/feat:feature.txt")).toBe("try 3");
  });

  test("no change over all tasks is stuck", async () => {
    const nothing = { write: { ".lazyass/progress.md": "done already" } };
    const w = world({
      files: { "feature.txt": "done" },
      scenario: { dispatch: ["feature"], build: [nothing, nothing] },
    });
    expect(await w.feature()).toContain("[feat] stuck: The Builders changed nothing.");
    expect(agents(w)).not.toContain("reviewer");
    expect(w.gh()).toHaveLength(0);
  });
});
