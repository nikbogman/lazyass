// Steering and pausing a bug fix, and what a change of direction leaves behind.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";

import { PLAN } from "./fake.ts";
import { cleanup, world } from "./helpers.ts";

setDefaultTimeout(180_000);
afterAll(cleanup);

const write = (path: string, text: string) => ({ write: { [path]: text }, commit: true });
const testStep = write("check.ts", 'if ((await Bun.file("feature.txt").text()) !== "done") process.exit(1);\n');
const fix = write("feature.txt", "done");
const [task1, task2] = [fix, write("part.txt", "two")];
const PLAN1 = PLAN.split("\n## Task 2")[0]!;
const CLEAN = `${PLAN1}\n## Task 2: Remove what is no longer wanted\nCheck the rest.\n`;

type World = ReturnType<typeof world>;
const bug = (scenario: object) =>
  world({
    files: { "check.ts": "process.exit(0);\n", "feature.txt": "bad" },
    scenario: { dispatch: ["bugfix"], ...scenario },
  });
const start = (w: World, ...extra: string[]) => w.cli(["start", "--name", "feat", ...extra, "add the feature"]);
const wait = async (w: World) => (await w.cli(["status", "feat", "--wait"])).out;
const agents = (w: World) =>
  w.calls().map((c) => (c.permissions.allow.includes("Edit(./.lazyass/reply.md)") ? "reply" : c.agent));

describe.concurrent("together", () => {
  test("a question during a bug fix changes nothing", async () => {
    const w = bug({ cause: [{ gate: "c" }], reply: ["answer: Soon."], build: [testStep, fix] });
    await start(w);
    await w.atGate("c");
    await w.cli(["steer", "feat", "how long?"]);
    w.go("c");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(agents(w)).toEqual(["dispatcher", "explorer", "reply", "builder", "builder", "reviewer"]);
    expect(w.state().recipe).toBe("bugfix");
  });

  for (const extra of [[], ["--recipe", "bugfix"]])
    test(`a change after the cause was found is planned ${extra.join(" ")}`, async () => {
      // The Planner also sends the first new spec back: it must not become a bug fix again.
      const w = bug({
        dispatch: ["bugfix", "feature"],
        plan: ["spec problem: too vague"],
        build: [{ ...testStep, gate: "t" }, task1, task2],
      });
      await start(w, ...extra);
      await w.atGate("t");
      await w.cli(["steer", "feat", "use golden stars"]);
      w.go("t");
      expect(await wait(w)).toStartWith("[feat] done");
      expect(agents(w)).toEqual([
        "dispatcher",
        "explorer",
        "builder",
        "reply",
        "planner",
        "dispatcher",
        "planner",
        "builder",
        "builder",
        "reviewer",
      ]);
      const planner = w.calls()[4];
      for (const part of ["use golden stars", "This started as a bug fix", "feature.txt:1 says bad"])
        expect(planner.prompt).toContain(part);
      const [pr] = w.gh();
      for (const part of ["## Cause\nfeature.txt:1", "`check.ts`", "## Tasks", "All passed."])
        expect(pr.body).toContain(part);
      expect(JSON.stringify(pr)).not.toContain("golden");
    });

  test("a bug fix pauses after the failing test and resumes with the fix", async () => {
    const w = bug({ build: [{ ...testStep, gate: "t" }, fix] });
    await start(w);
    await w.atGate("t");
    await w.cli(["pause", "feat"]);
    w.go("t");
    expect(await wait(w)).toStartWith("[feat] paused by you, at: fixing");
    expect(agents(w)).toEqual(["dispatcher", "explorer", "builder"]);
    await w.cli(["resume", "feat"]);
    expect(await wait(w)).toStartWith("[feat] done");
    expect(agents(w)).toEqual(["dispatcher", "explorer", "builder", "builder", "reviewer"]);
  });

  test("dropping the last task still leaves something that runs the checks", async () => {
    const w = world({
      scenario: { dispatch: ["feature"], plan: [PLAN, PLAN1, CLEAN], build: [{ ...task1, gate: "a" }, { write: {} }] },
    });
    await start(w);
    await w.atGate("a");
    await w.cli(["steer", "feat", "leave out the second part"]);
    w.go("a");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(agents(w)).toEqual([
      "dispatcher",
      "planner",
      "builder",
      "reply",
      "planner",
      "planner",
      "builder",
      "reviewer",
    ]);
    expect(w.gh()[0].body).toContain("All passed.");
  });

  test("a draft doesn't list findings from before a change of direction", async () => {
    const broken = (n: number) => write("feature.txt", `try ${n}`);
    const w = world({
      scenario: {
        dispatch: ["feature"],
        plan: [PLAN, `${PLAN}\n## Task 3: Stars\nAdd them.\n`],
        review: [
          { gate: "r", text: "## Blocking B1: old trouble\nIn part.txt.\n\n## Note N1: old remark\nIn part.txt.\n" },
        ],
        build: [task1, task2, broken(1), broken(2), broken(3)],
      },
    });
    await start(w);
    await w.atGate("r");
    await w.cli(["steer", "feat", "use golden stars"]);
    w.go("r");
    expect(await wait(w)).toStartWith("[feat] stuck: Checks still fail after 3 attempts (task 3/3)");
    expect(w.gh()[0].args).toContain("--draft");
    expect(w.gh()[0].body).not.toContain("old ");
  });
});
