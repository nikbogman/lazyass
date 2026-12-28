// A killed feature run continues where it was.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { killTree } from "../src/process.ts";
import { cleanup, until, world } from "./helpers.ts";

setDefaultTimeout(180_000);
afterAll(cleanup);

const task1 = { write: { "feature.txt": "done" }, commit: true };
const task2 = { write: { "part.txt": "two" }, commit: true };
const BLOCKING = "## Blocking B1: broken\nIn part.txt.\n";

/** Starts, waits for the hanging agent, checks the status, kills the run and runs it again. */
async function killAndRun(scenario: object, step: string) {
  const w = world({ scenario: { dispatch: ["feature"], ...scenario } });
  await w.cli(["start", "--name", "feat", "add the feature"]);
  const pid = join(w.scenario, "child.pid");
  await until(() => existsSync(pid) && readFileSync(pid, "utf8"), 150_000); // the whole suite runs at once
  expect((await w.cli(["status", "feat"])).out).toStartWith(`[feat] running: ${step}\nRecipe: feature`);
  await killTree(w.state().pid);
  await until(async () => (await w.cli(["status", "feat"])).out.includes("dead"));
  expect((await w.cli(["run", "feat"])).out).toBe("[feat] done: https://github.example/pr/1");
  return { w, agents: w.calls().map((c) => c.agent) };
}

describe.concurrent("resume", () => {
  test("killed during task 2", async () => {
    const hang = { write: { "wip.txt": "half" }, hang: true };
    const { w, agents } = await killAndRun({ build: [task1, hang, task2] }, "task 2/2");
    expect(agents).toEqual(["dispatcher", "planner", "builder", "builder", "builder", "reviewer"]);
    expect(w.calls()[4].prompt).toContain("Task 2 of 2");
    expect(w.files(w.origin, "lazyass/feat")).toContain("wip.txt");
  });

  test("killed during a review", async () => {
    const { w, agents } = await killAndRun(
      { build: [task1, task2], review: [BLOCKING, { hang: true }] },
      "review, round 2",
    );
    // Round 1 and its fix are not repeated.
    expect(agents).toEqual([
      "dispatcher",
      "planner",
      "builder",
      "builder",
      "reviewer",
      "builder",
      "reviewer",
      "reviewer",
    ]);
    expect(w.gh()[0].body).toContain("2 review rounds.");
  });
});
