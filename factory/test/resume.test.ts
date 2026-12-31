// A killed feature run continues where it was.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { killTree } from "../src/process.ts";
import { cleanup, until, world, write } from "./helpers.ts";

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
  test("lazyass itself failed: goes on from that step, as often as it takes, with the work kept", async () => {
    const broken = { write: { "wip.txt": "half" }, delete: ["missing.txt"] }; // the scripted agent throws
    const w = world({ scenario: { dispatch: ["feature"], build: [task1, broken, broken, broken, task2] } });
    const out = await w.feature();
    expect(out).toStartWith("[feat] stuck: lazyass failed: ");
    expect(out).toContain("To go on from there: lazyass resume feat");
    const resume = async () => {
      expect((await w.cli(["resume", "feat"])).out).toBe("[feat] resumed.");
      return (await w.cli(["status", "feat", "--wait"])).out;
    };
    expect((await w.cli(["steer", "feat", "use stars"])).err).toContain("then: lazyass resume feat");
    expect((await w.cli(["update", "feat"])).out).toContain("lazyass resume feat");
    expect(await resume()).toStartWith("[feat] stuck: lazyass failed: ");
    // As an older version saved it.
    const old = { ...w.state(), reason: "lazyass failed: something" };
    write(w.home, { "features/feat/state.json": JSON.stringify(old) });
    expect(await resume()).toStartWith("[feat] stuck: lazyass failed: ");
    expect(await resume()).toStartWith("[feat] done");

    const builders = w.calls().filter((c) => c.agent === "builder");
    expect(builders).toHaveLength(5);
    for (const { prompt } of builders.slice(1)) expect(prompt).toContain("Task 2 of 2");
    expect(w.files(w.origin, "lazyass/feat")).toEqual(expect.arrayContaining(["feature.txt", "wip.txt", "part.txt"]));
  });

  test("lazyass itself failed while a message was read: the message still counts", async () => {
    const w = world({ scenario: { dispatch: ["question"] } });
    await w.feature();
    // The accepted spec can't be written here.
    const spec = join(w.worktree(), ".lazyass", "spec.md");
    rmSync(spec, { recursive: true, force: true });
    mkdirSync(join(spec, "x"), { recursive: true });
    await w.cli(["steer", "feat", "keep them"]);
    expect((await w.cli(["status", "feat", "--wait"])).out).toStartWith("[feat] stuck: lazyass failed: ");
    expect(w.state().change).toBeDefined(); // read, and not applied
    rmSync(spec, { recursive: true });
    await w.cli(["resume", "feat"]);
    expect((await w.cli(["status", "feat", "--wait"])).out).toStartWith("[feat] done");
    expect(w.state().messages).toMatchObject([{ words: "keep them", reply: "Will do: the new way" }]);
    expect(w.state().spec).toContain("## Goal\nThe new way");
  });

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
