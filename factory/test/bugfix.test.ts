// The bugfix recipe: cause, failing test, fix, review.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parseCause } from "../src/agents/parse.ts";
import { killTree } from "../src/process.ts";
import { CAUSE } from "./fake.ts";
import { cleanup, commitToMain, sh, until, world } from "./helpers.ts";

setDefaultTimeout(180_000);
afterAll(cleanup);

// Every "<name>.test" file holds "<file>=<wanted content>".
const CHECK = `for (const t of new Bun.Glob("*.test").scanSync(".")) {
  const [file, want] = (await Bun.file(t).text()).split("=");
  if (await Bun.file(file).text() !== want) { console.log("CHECK SAYS: " + t + " fails"); process.exit(1); }
}
`;
const commit = (path: string, text: string) => ({ write: { [path]: text }, commit: true });
const testStep = commit("bug.test", "feature.txt=done");
const fix = commit("feature.txt", "done");
const passing = commit("bug.test", "feature.txt=bad");
const BLOCKING = "## Blocking B1: half fixed\nIn part.txt.\n";

const bug = (scenario: object = {}, files: Record<string, string> = {}) =>
  world({
    files: { "check.ts": CHECK, "feature.txt": "bad", ...files },
    scenario: { dispatch: ["bugfix"], build: [testStep, fix], ...scenario },
  });
const of = (w: ReturnType<typeof world>, agent: string) => w.calls().filter((c) => c.agent === agent);
const agents = (w: ReturnType<typeof world>) => w.calls().map((c) => c.agent);
const steps = (w: ReturnType<typeof world>) =>
  w
    .log()
    .filter((e) => e.agent)
    .map((e) => e.step);

test("the cause format", () => {
  expect(parseCause(CAUSE)).toMatchObject({ summary: "feature.txt:1 says bad instead of done." });
  expect(parseCause(CAUSE.replace("Expect done in feature.txt.", "No test: only in a browser."))).toMatchObject({
    noTest: "only in a browser.",
  });
  expect(parseCause("Not found: read list.ts; no rating field.")).toEqual({
    notFound: "read list.ts; no rating field.",
  });
  const bad = [
    "",
    "not found:",
    "Here is the cause.\n" + CAUSE,
    CAUSE.replace("feature.txt:1", "feature.txt"),
    CAUSE.replace("The user sees bad.", ""),
    CAUSE.split("## Shared by")[0]!,
    CAUSE.replace("## Effect", "## Symptom"),
    CAUSE.replace("Expect done in feature.txt.", "no test:"),
  ];
  for (const text of bad) expect([text, "error" in parseCause(text)]).toEqual([text, true]);
});

describe.concurrent("bugfix", () => {
  test("request to pull request", async () => {
    const w = bug();
    expect(await w.feature("feature.txt says bad", ["--recipe", "bugfix"])).toStartWith(
      "[feat] done: https://github.example/pr/1",
    );

    expect(w.calls().map((c) => [c.agent, c.level, c.effort])).toEqual([
      ["dispatcher", "strong", "high"],
      ["explorer", "standard", "medium"],
      ["builder", "standard", "medium"],
      ["builder", "standard", "medium"],
      ["reviewer", "strong", "high"],
    ]);
    expect(steps(w)).toEqual(["dispatch", "finding the cause", "writing a failing test", "fixing", "review, round 1"]);
    const [dispatcher, explorer, writer, fixer, reviewer] = w.calls();
    expect(dispatcher.prompt).toContain("bugfix: for something that worked");
    expect(dispatcher.prompt).toContain("Use `bugfix`.");
    expect(explorer.prompt).toContain("feature.txt says bad");
    expect(explorer.instructions).toContain("## Job: cause");
    expect(explorer.instructions).not.toContain("Job: cleanup");
    expect(writer.prompt).toContain("write only a failing test");
    expect(writer.prompt).toContain("feature.txt:1 says bad");
    expect(writer.prompt).not.toContain("CHECK SAYS");
    for (const part of [
      "fix the bug",
      "in `bug.test`",
      "Don't weaken or delete it",
      "CHECK SAYS: bug.test fails",
      "feature.txt:1 says bad",
    ])
      expect(fixer.prompt).toContain(part);
    expect(fixer.prompt).not.toContain("The last attempt");
    expect(reviewer.instructions).toContain("Checklist: behaviour");
    expect(reviewer.instructions).not.toContain("Checklist: spec");
    expect(reviewer.prompt).toContain("CHECK SAYS: bug.test fails");
    expect(reviewer.prompt).not.toContain("changed after that");

    // The Explorer reads and writes its one file; no Bash, no bare Glob or Grep rules.
    expect(explorer.permissions.tools).toEqual(["Read", "Edit", "Write", "Glob", "Grep"]);
    expect(explorer.permissions.allow).toEqual(["Read(./**)", "Edit(./.lazyass/cause.md)"]);
    for (const rule of ["Bash(git push:*)", "Read(./secrets/**)", "Edit(./lazyass.toml)"])
      expect(explorer.permissions.deny).toContain(rule);
    for (const builder of [writer, fixer]) expect(builder.permissions.deny).toContain("Edit(./.lazyass/cause.md)");

    const [pr] = w.gh();
    expect(pr.args).not.toContain("--draft");
    expect(pr.body).toContain("## Cause\nfeature.txt:1 says bad instead of done.");
    expect(pr.body).toContain("## Test\nA test was added and failed before the fix: `bug.test`.");
    expect(pr.body).toContain("All passed.");
    for (const part of ["CHECK SAYS", "## Tasks", "changed or deleted"]) expect(pr.body).not.toContain(part);
    expect(w.files(w.origin, "lazyass/feat")).toContain("bug.test");
  });

  test("a test that doesn't fail is sent back, then stuck", async () => {
    const w = bug({ build: [passing, { write: {} }, { write: {} }] });
    expect(await w.feature()).toStartWith("[feat] stuck: The checks still don't fail after 3 attempts at a test");
    const builders = of(w, "builder");
    expect(builders.map((c) => c.level)).toEqual(["standard", "strong", "strong"]);
    expect(builders[1].prompt).toContain("The checks still passed");
    expect(steps(w).at(-1)).toBe("writing a failing test, attempt 3");
    expect(w.gh()[0].args).toContain("--draft");
    expect(w.gh()[0].body).toContain("No failing test was written.");
  });

  test("checks already failing on the untouched code", async () => {
    const w = bug({}, { "old.test": "feature.txt=other" });
    const out = await w.feature();
    expect(out).toStartWith("[feat] stuck: The checks already fail on the untouched code");
    expect(out).toContain("CHECK SAYS: old.test fails");
    expect(agents(w)).toEqual(["dispatcher", "explorer"]);
    expect(w.remoteBranch()).toBe("");
    expect(w.gh()).toHaveLength(0);
  });

  test("no test", async () => {
    const cause = CAUSE.replace("Expect done in feature.txt.", "no test: only visible in a browser.");
    const w = bug({ cause: [cause], build: [fix] });
    expect(await w.feature()).toStartWith("[feat] done");
    expect(agents(w)).toEqual(["dispatcher", "explorer", "builder", "reviewer"]);
    expect(steps(w)[2]).toBe("fixing");
    for (const call of w.calls().slice(2))
      expect(call.prompt).toContain("There is no automated test: only visible in a browser.");
    expect(w.gh()[0].body).toContain("## Test\nNo automated test: only visible in a browser.");
  });

  test("not found pushes nothing", async () => {
    const w = bug({ cause: ["not found: read feature.txt; nothing writes it."] });
    expect(await w.feature()).toStartWith("[feat] stuck: not found: read feature.txt; nothing writes it.");
    expect(agents(w)).toEqual(["dispatcher", "explorer"]);
    expect(w.remoteBranch()).toBe("");
    expect(w.gh()).toHaveLength(0);
  });

  test("an invalid cause is retried once", async () => {
    const w = bug({ cause: ["it is broken"] });
    expect(await w.feature()).toStartWith("[feat] done");
    expect(of(w, "explorer")[1].prompt).toContain("Your last cause.md was rejected");
  });

  test("a blocking finding goes to a strong Builder, and a weakened test is pointed out", async () => {
    const w = bug({
      review: [BLOCKING],
      build: [
        testStep,
        fix,
        { steps: [commit("bug.test", "feature.txt=done"), { delete: ["bug.test"], commit: true }] },
      ],
    });
    expect(await w.feature()).toStartWith("[feat] done");
    expect(agents(w).slice(4)).toEqual(["reviewer", "builder", "reviewer"]);
    const again = of(w, "builder")[2];
    expect(again.level).toBe("strong");
    for (const part of ["### B1: half fixed", "feature.txt:1 says bad", "in `bug.test`"])
      expect(again.prompt).toContain(part);
    expect(of(w, "reviewer")[1].prompt).toContain(
      "## The test was changed after that\nJudge whether it was weakened.\nD\tbug.test",
    );
    expect(steps(w)[5]).toBe("fixing, round 1");
    expect(w.gh()[0].body).toContain("It was changed or deleted after that:\n- D\tbug.test");
    expect(w.gh()[0].body).not.toContain("CHECK SAYS");
  });

  test("a fix that never passes is a draft without the check output", async () => {
    const bad = (n: number) => commit("feature.txt", `try ${n}`);
    const w = bug({ build: [testStep, bad(1), bad(2), bad(3)] });
    expect(await w.feature()).toStartWith("[feat] stuck: Checks still fail after 3 attempts.");
    expect(w.gh()[0].args).toContain("--draft");
    expect(w.gh()[0].body).toContain("Not passing, or not finished.");
    expect(w.gh()[0].body).not.toContain("CHECK SAYS");
    expect(sh(w.origin, "git", "show", "lazyass/feat:feature.txt")).toBe("try 3");
  });

  test("an update from main that a Builder resolves is reviewed as a bugfix", async () => {
    const w = bug({ build: [testStep, { ...fix, gate: "g" }, fix] });
    await w.cli(["start", "--name", "feat", "feature.txt says bad"]);
    await w.atGate("g");
    commitToMain(w.project, { "feature.txt": "other" });
    w.go("g");
    expect((await w.cli(["status", "feat", "--wait"])).out).toStartWith("[feat] done");

    expect(agents(w).slice(4)).toEqual(["reviewer", "builder", "reviewer"]);
    expect(of(w, "builder")[2].prompt).toContain("resolve the conflicts with main");
    const again = of(w, "reviewer")[1];
    expect(again.instructions).toContain("Checklist: behaviour");
    for (const part of ["## Main was just merged", "## Cause", "## The failing test"])
      expect(again.prompt).toContain(part);
    expect(w.gh().find((c) => c.args[1] === "create")!.body).toContain("was reviewed again");
    expect(sh(w.origin, "git", "show", "lazyass/feat:feature.txt")).toBe("done");
  });
});

/** Starts, waits for the hanging agent, checks the status, kills the run and runs it again. */
async function killAndRun(scenario: object, step: string) {
  const w = bug(scenario);
  await w.cli(["start", "--name", "feat", "feature.txt says bad"]);
  const pid = join(w.scenario, "child.pid");
  await until(() => existsSync(pid) && readFileSync(pid, "utf8"), 150_000);
  expect((await w.cli(["status", "feat"])).out).toStartWith(`[feat] running: ${step}\nRecipe: bugfix`);
  await killTree(w.state().pid);
  await until(async () => (await w.cli(["status", "feat"])).out.includes("dead"));
  expect((await w.cli(["run", "feat"])).out).toBe("[feat] done: https://github.example/pr/1");
  return w;
}

describe.concurrent("bugfix resume", () => {
  test("killed while finding the cause", async () => {
    const w = await killAndRun({ cause: [{ hang: true }] }, "finding the cause");
    expect(agents(w)).toEqual(["dispatcher", "explorer", "explorer", "builder", "builder", "reviewer"]);
  });

  test("killed while writing the failing test", async () => {
    const hang = { write: { "wip.txt": "half" }, hang: true };
    const w = await killAndRun({ build: [hang, testStep, fix] }, "writing a failing test");
    expect(agents(w)).toEqual(["dispatcher", "explorer", "builder", "builder", "builder", "reviewer"]);
    expect(of(w, "builder")[1].prompt).toContain("write only a failing test");
    expect(w.files(w.origin, "lazyass/feat")).toContain("wip.txt");
  });

  test("killed during the review", async () => {
    const w = await killAndRun({ review: [{ hang: true }] }, "review, round 1");
    // Neither the test nor the fix is done again.
    expect(agents(w)).toEqual(["dispatcher", "explorer", "builder", "builder", "reviewer", "reviewer"]);
  });

  test("killed during the fix", async () => {
    const hang = { write: { "wip.txt": "half" }, hang: true };
    const w = await killAndRun({ build: [testStep, hang, fix] }, "fixing");
    // The test is not written again.
    expect(agents(w)).toEqual(["dispatcher", "explorer", "builder", "builder", "builder", "reviewer"]);
    expect(of(w, "builder")[2].prompt).toContain("fix the bug");
    expect(w.files(w.origin, "lazyass/feat")).toContain("wip.txt");
  });
});
