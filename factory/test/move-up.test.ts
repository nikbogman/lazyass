// A quick whose Builder finds it too big continues as a feature.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parseBigger, withRecipe } from "../src/agents/parse.ts";
import { killTree } from "../src/process.ts";
import { cleanup, sh, until, world } from "./helpers.ts";

setDefaultTimeout(180_000);
afterAll(cleanup);

const WHY = "it needs a plan and a review";
const report = { ".lazyass/bigger.md": `bigger: ${WHY}\n` };
const bigger = { write: report };
const wrong = { write: { ".lazyass/bigger.md": "this is too much\nfor me\n" } };
const task1 = { write: { "feature.txt": "done" }, commit: true };
const task2 = { write: { "part.txt": "two" }, commit: true };
const MOVED = ["dispatcher", "builder", "planner", "builder", "builder", "reviewer"];

type World = ReturnType<typeof world>;
const agents = (w: World) => w.calls().map((c) => c.agent);
const of = (w: World, agent: string) => w.calls().filter((c) => c.agent === agent);
const start = (w: World, extra: string[] = []) => w.cli(["start", "--name", "feat", ...extra, "add the feature"]);
const wait = async (w: World) => (await w.cli(["status", "feat", "--wait"])).out;
const status = async (w: World) => (await w.cli(["status", "feat"])).out;

test("the report", () => {
  expect(parseBigger("bigger: two screens\r\n")).toEqual({ why: "two screens" });
  for (const text of ["", "bigger:", "bigger: \n", "too big: yes", "bigger: a\nand b", "note\nbigger: a"])
    expect([text, "error" in parseBigger(text)]).toEqual([text, true]);
});

test("the spec's new recipe line", () => {
  const spec = "## Request\n## Recipe\nsoup\n\n## Recipe\nquick\n\n## Goal\nx\n";
  expect(withRecipe(spec, "feature: costs $& and $1")).toBe(
    "## Request\n## Recipe\nsoup\n\n## Recipe\nfeature: costs $& and $1\n\n## Goal\nx\n",
  );
  expect(withRecipe("## Recipe\r\nquick\r\n", "feature: y")).toBe("## Recipe\nfeature: y\n");
});

describe.concurrent("moving up", () => {
  test("a report continues as a feature, with the work so far kept", async () => {
    const committed = { write: { "done.txt": "committed" }, commit: true };
    const left = { write: { "wip.txt": "half", ...report } };
    const w = world({ scenario: { build: [{ steps: [committed, left] }, task1, task2] } });
    expect(await w.feature()).toStartWith("[feat] done");
    expect(agents(w)).toEqual(MOVED);
    const tree = w.files(w.origin, "lazyass/feat");
    for (const file of ["done.txt", "wip.txt", "feature.txt", "part.txt"]) expect(tree).toContain(file);
    const [planner] = of(w, "planner");
    for (const part of [WHY, "A\tdone.txt", "A\twip.txt"]) expect(planner.prompt).toContain(part);
    const [pr] = w.gh();
    expect(pr.args).not.toContain("--draft");
    expect(pr.body).toContain("## Tasks");
    expect(await status(w)).toContain(`Recipe: feature: moved up from quick: ${WHY}`);
    expect(w.state().spec).toContain(`## Recipe\nfeature: moved up from quick: ${WHY}\n\n## Goal\nAdd the feature`);
    expect(w.state().spec).toContain("## Done when\n- [ ] feature.txt says done");
    expect(of(w, "builder").map((c) => c.instructions.includes("## Job: quick"))).toEqual([true, false, false]);
  });

  test("with nothing changed it is not stuck", async () => {
    const w = world({ scenario: { build: [bigger, task1, task2] } });
    expect(await w.feature()).toStartWith("[feat] done");
    expect(agents(w)).toEqual(MOVED);
    expect(of(w, "planner")[0].prompt).toContain("### Files changed on the branch so far\nNone.");
    expect(w.gh()[0].args).not.toContain("--draft");
  });

  test("a report after failed checks starts the attempts again", async () => {
    const half = { write: { "feature.txt": "half" }, commit: true };
    const w = world({ scenario: { build: [half, bigger, task1, task2] } });
    expect(await w.feature()).toStartWith("[feat] done");
    expect(agents(w)).toEqual(["dispatcher", "builder", "builder", "planner", "builder", "builder", "reviewer"]);
    const builders = of(w, "builder");
    expect(builders[1].prompt).toContain("CHECK SAYS");
    expect(builders[2].level).toBe("standard");
    expect(builders[2].prompt).not.toContain("CHECK SAYS");
  });

  test("a chosen quick stays one", async () => {
    const w = world({ scenario: { build: [{ steps: [bigger, task1] }] } });
    expect(await w.feature("add the feature", ["--recipe", "quick"])).toStartWith("[feat] done");
    expect(agents(w)).toEqual(["dispatcher", "builder"]);
    expect(of(w, "builder")[0].instructions).not.toContain("bigger.md");
    expect(w.state().recipe).toBe("quick");
  });

  test("a Builder of a feature can't report", async () => {
    const w = world({ scenario: { dispatch: ["feature"], build: [{ steps: [bigger, task1] }, task2] } });
    expect(await w.feature()).toStartWith("[feat] done");
    expect(agents(w)).toEqual(["dispatcher", "planner", "builder", "builder", "reviewer"]);
    expect(w.state().movedUp).toBeUndefined();
  });

  test("a report in the wrong form is sent back once", async () => {
    const w = world({ scenario: { build: [wrong, task1] } });
    expect(await w.feature()).toStartWith("[feat] done");
    expect(agents(w)).toEqual(["dispatcher", "builder", "builder"]);
    const [first, second] = of(w, "builder");
    expect(first.prompt).not.toContain("was rejected");
    expect(second.prompt).toContain("## Your last bigger.md was rejected\n`.lazyass/bigger.md` must be");
    expect(second.level).toBe("standard");
    expect([w.state().recipe, w.state().rejected]).toEqual(["quick", undefined]);
  });

  test("a report in the wrong form twice is stuck", async () => {
    const w = world({ scenario: { build: [wrong, wrong] } });
    const out = await w.feature();
    expect(out).toContain("[feat] stuck: The Builder's bigger.md was rejected twice.");
    expect(out).not.toContain("this is too much");
    expect(agents(w)).toEqual(["dispatcher", "builder", "builder"]);
  });

  test("paused right after moving up, resume goes on with the Planner", async () => {
    const w = world({ scenario: { build: [{ ...bigger, gate: "a" }, task1, task2] } });
    await start(w);
    await w.atGate("a");
    await w.cli(["pause", "feat"]);
    w.go("a");
    await until(async () => (await status(w)).startsWith("[feat] paused"), 150_000);
    expect([w.state().phase, w.state().recipe]).toEqual(["plan", "feature"]);
    expect(agents(w)).toEqual(["dispatcher", "builder"]);
    await w.cli(["resume", "feat"]);
    expect(await wait(w)).toStartWith("[feat] done");
    expect(agents(w)).toEqual(MOVED);
  });

  test("killed right after moving up, run goes on as a feature", async () => {
    const w = world({ scenario: { build: [bigger, task1, task2], plan: [{ hang: true }] } });
    await start(w);
    const pid = join(w.scenario, "child.pid");
    await until(() => existsSync(pid) && readFileSync(pid, "utf8"), 150_000);
    expect(await status(w)).toStartWith("[feat] running: planning\nRecipe: feature");
    await killTree(w.state().pid);
    await until(async () => (await status(w)).includes("dead"));
    expect((await w.cli(["run", "feat"])).out).toStartWith("[feat] done");
    expect(agents(w)).toEqual(["dispatcher", "builder", "planner", "planner", "builder", "builder", "reviewer"]);
    expect(of(w, "planner")[1].prompt).toContain(WHY);
  });

  test("a message sent during the report is handled as in a feature", async () => {
    const w = world({ scenario: { build: [{ ...bigger, gate: "a" }, task1, task2] } });
    await start(w);
    await w.atGate("a");
    await w.cli(["steer", "feat", "use golden stars"]);
    w.go("a");
    expect(await wait(w)).toStartWith("[feat] done");
    const reply = w.calls().find((c) => c.permissions.allow.includes("Edit(./.lazyass/reply.md)"));
    // Read while it was still a quick. The change goes on as the feature it has moved up to.
    expect(reply).toBeDefined();
    expect(w.state().recipe).toBe("feature");
    const planner = of(w, "planner")[0].prompt;
    for (const part of ["use golden stars", WHY]) expect(planner).toContain(part);
    expect(sh(w.origin, "git", "log", "-p", "main..lazyass/feat")).not.toContain("use golden stars");
  });

  test("a spec sent back after moving up keeps the reason", async () => {
    const w = world({
      scenario: {
        dispatch: ["ok", "feature"],
        plan: ["spec problem: the goal is unclear"],
        build: [bigger, task1, task2],
      },
    });
    expect(await w.feature()).toStartWith("[feat] done");
    expect(agents(w)).toEqual([
      "dispatcher",
      "builder",
      "planner",
      "dispatcher",
      "planner",
      "builder",
      "builder",
      "reviewer",
    ]);
    expect(of(w, "planner")[1].prompt).toContain(WHY);
  });
});
