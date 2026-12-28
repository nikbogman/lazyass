// The cleanup recipe: list, missing tests, removal, review.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parseRemovals } from "../src/agents/parse.ts";
import { killTree } from "../src/process.ts";
import { REMOVALS } from "./fake.ts";
import { cleanup, commitToMain, CONFIG, sh, until, world } from "./helpers.ts";

setDefaultTimeout(180_000);
afterAll(cleanup);

// Every "<name>.test" file holds "<file>=<wanted content>".
const CHECK = `for (const t of new Bun.Glob("*.test").scanSync(".")) {
  const [file, want] = (await Bun.file(t).text()).split("=");
  if (await Bun.file(file).text() !== want) { console.log("CHECK SAYS: " + t + " fails"); process.exit(1); }
}
`;
const commit = (path: string, text: string) => ({ write: { [path]: text }, commit: true });
const tests = commit("keep.test", "feature.txt=done");
const removal = { delete: ["old.txt"], commit: true };
const COVERED = REMOVALS.replace("- Expect feature.txt to stay as it is.", "none: check.ts covers it.");
const BLOCKING = "## Blocking B1: still used\nIn part.txt.\n";

const tidy = (scenario: object = {}, o: { files?: Record<string, string>; config?: object } = {}) =>
  world({
    config: o.config,
    files: { "check.ts": CHECK, "feature.txt": "done", "old.txt": "unused", ...o.files },
    scenario: { dispatch: ["cleanup"], build: [tests, removal], ...scenario },
  });
const of = (w: ReturnType<typeof world>, agent: string) => w.calls().filter((c) => c.agent === agent);
const agents = (w: ReturnType<typeof world>) => w.calls().map((c) => c.agent);
const steps = (w: ReturnType<typeof world>) =>
  w
    .log()
    .filter((e) => e.agent)
    .map((e) => e.step);
const nothingPublished = (w: ReturnType<typeof world>) => {
  expect(w.remoteBranch()).toBe("");
  expect(w.gh()).toHaveLength(0);
};

test("the removals format", () => {
  expect(parseRemovals(REMOVALS)).toEqual({
    text: REMOVALS.trim(),
    remove: "- old.txt: nothing reads it. Tests: missing",
    unsure: "None",
  });
  expect(parseRemovals(COVERED)).toMatchObject({ noTests: "check.ts covers it." });
  expect(parseRemovals(COVERED.replace("none:", "- None:"))).toMatchObject({ noTests: "check.ts covers it." });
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
    REMOVALS.replace("- Expect feature.txt to stay as it is.", "- none"),
    REMOVALS.replace("- Expect feature.txt to stay as it is.", "Some tests."),
  ];
  for (const text of bad) expect([text, "error" in parseRemovals(text)]).toEqual([text, true]);
});

describe.concurrent("cleanup", () => {
  test("request to pull request", async () => {
    const w = tidy();
    expect(await w.feature("remove what nobody reads", ["--recipe", "cleanup"])).toStartWith(
      "[feat] done: https://github.example/pr/1",
    );

    expect(w.calls().map((c) => [c.agent, c.level])).toEqual([
      ["dispatcher", "strong"],
      ["explorer", "standard"],
      ["builder", "standard"],
      ["builder", "standard"],
      ["reviewer", "strong"],
    ]);
    expect(steps(w)).toEqual([
      "dispatch",
      "listing what to remove",
      "writing missing tests",
      "removing",
      "review, round 1",
    ]);
    const [dispatcher, explorer, writer, remover, reviewer] = w.calls();
    expect(dispatcher.prompt).toContain("cleanup: for removing what is unused");
    expect(dispatcher.prompt).toContain("Use `cleanup`.");
    expect(explorer.prompt).toContain("remove what nobody reads");
    expect(explorer.instructions).toContain("## Job: cleanup");
    expect(explorer.instructions).not.toContain("Job: cause");
    expect(explorer.permissions.allow).toEqual(["Read(./**)", "Edit(./.lazyass/removals.md)"]);
    for (const part of ["write only the missing tests", "Expect feature.txt to stay as it is."])
      expect(writer.prompt).toContain(part);
    for (const part of [
      "remove what is listed",
      "- old.txt: nothing reads it.",
      "in `keep.test`",
      "don't weaken or delete them",
    ])
      expect(remover.prompt).toContain(part);
    for (const builder of [writer, remover]) expect(builder.permissions.deny).toContain("Edit(./.lazyass/removals.md)");
    expect(reviewer.instructions).toContain("Checklist: cleanup");
    expect(reviewer.instructions).not.toContain("Checklist: behaviour");
    expect(reviewer.instructions).not.toContain("Checklist: spec");
    expect(reviewer.prompt).toContain("- old.txt: nothing reads it.");
    expect(reviewer.prompt).toContain("commits changed these files: `keep.test`.");
    expect(reviewer.prompt).not.toContain("changed after that");

    const [pr] = w.gh();
    expect(pr.args).not.toContain("--draft");
    for (const part of [
      "## Listed for removal\n- old.txt: nothing reads it. Tests: missing",
      "## Left in place as unsure\nNone",
      "## Tests\nAdded before anything was removed: `keep.test`.\nNot changed after that.",
      "All passed.",
    ])
      expect(pr.body).toContain(part);
    for (const part of ["CHECK SAYS", "remove what nobody reads", "## Tasks"]) expect(pr.body).not.toContain(part);

    // The tests are committed before anything is removed.
    expect(sh(w.origin, "git", "log", "--reverse", "--format=%s", "main..lazyass/feat")).toBe(
      "work on keep.test\nwork on old.txt",
    );
    expect(w.files(w.origin, "lazyass/feat")).not.toContain("old.txt");
  });

  test("no missing tests", async () => {
    const w = tidy({ removals: [COVERED], build: [removal] });
    expect(await w.feature()).toStartWith("[feat] done");
    expect(agents(w)).toEqual(["dispatcher", "explorer", "builder", "reviewer"]);
    expect(steps(w)[2]).toBe("removing");
    expect(of(w, "reviewer")[0].prompt).toContain("## Tests added first\nNone: check.ts covers it.");
    expect(w.gh()[0].body).toContain("## Tests\nNone were added: check.ts covers it.");
  });

  test("checks already failing on the untouched code", async () => {
    const w = tidy({}, { files: { "old.test": "feature.txt=other" } });
    const out = await w.feature();
    expect(out).toStartWith(
      "[feat] stuck: The checks already fail on the untouched code, so unchanged behaviour couldn't be shown.",
    );
    expect(agents(w)).toEqual(["dispatcher"]);
    nothingPublished(w);
  });

  test("nothing to remove", async () => {
    const w = tidy({ removals: ["nothing to remove: read everything; all of it is used."] });
    expect(await w.feature()).toStartWith("[feat] stuck: nothing to remove: read everything; all of it is used.");
    expect(agents(w)).toEqual(["dispatcher", "explorer"]);
    nothingPublished(w);
  });

  test("a Builder that removes nothing after the tests were added is stuck", async () => {
    const w = tidy({ build: [tests, { write: {} }] });
    expect(await w.feature()).toStartWith("[feat] stuck: The Builder removed nothing that was listed.");
    expect(agents(w)).toEqual(["dispatcher", "explorer", "builder", "builder"]);
    expect(w.gh()[0].args).toContain("--draft");
  });

  test("an invalid list is sent back once", async () => {
    const w = tidy({ removals: ["remove it all"] });
    expect(await w.feature()).toStartWith("[feat] done");
    expect(of(w, "explorer")[1].prompt).toContain("Your last removals.md was rejected");
  });

  test("a blocking finding goes to a strong Builder, and a deleted test is pointed out", async () => {
    const broken = commit("feature.txt", "broken");
    const fixed = { steps: [commit("feature.txt", "done"), removal] };
    const w = tidy({
      review: [BLOCKING],
      build: [tests, broken, fixed, { delete: ["keep.test"], commit: true }],
    });
    expect(await w.feature()).toStartWith("[feat] done");
    expect(agents(w).slice(5)).toEqual(["reviewer", "builder", "reviewer"]);
    const again = of(w, "builder")[3];
    expect(again.level).toBe("strong");
    for (const part of ["### B1: still used", "- old.txt: nothing reads it.", "in `keep.test`"])
      expect(again.prompt).toContain(part);
    expect(of(w, "reviewer")[1].prompt).toContain(
      "## The tests were changed after that\nJudge whether they were weakened.\nD\tkeep.test",
    );
    expect(steps(w).at(-2)).toBe("fixing, round 1");
    expect(w.gh()[0].body).toContain("Changed or deleted after that:\n- D\tkeep.test");
    expect(w.gh()[0].body).not.toContain("CHECK SAYS");
  });

  test("no Verifier runs, and the pull request says why", async () => {
    const config = { ...CONFIG, verify: { map: "docs/map", start: "bun app.ts" } };
    const w = tidy({}, { config });
    expect(await w.feature()).toStartWith("[feat] done");
    expect(agents(w)).not.toContain("verifier");
    expect(w.gh()[0].body).toContain(
      "## Not checked in the app\ncleanups are not checked, because behaviour must not change",
    );
  });

  test("an update from main that a Builder resolves is reviewed as a cleanup", async () => {
    const w = tidy({ build: [tests, { ...removal, gate: "g" }, removal] });
    await w.cli(["start", "--name", "feat", "remove what nobody reads"]);
    await w.atGate("g");
    commitToMain(w.project, { "old.txt": "changed on main" });
    w.go("g");
    expect((await w.cli(["status", "feat", "--wait"])).out).toStartWith("[feat] done");

    expect(agents(w).slice(4)).toEqual(["reviewer", "builder", "reviewer"]);
    expect(of(w, "builder")[2].prompt).toContain("resolve the conflicts with main");
    const again = of(w, "reviewer")[1];
    expect(again.instructions).toContain("Checklist: cleanup");
    for (const part of ["## Main was just merged", "## What the Explorer listed", "## Tests added first"])
      expect(again.prompt).toContain(part);
    expect(w.gh().find((c) => c.args[1] === "create")!.body).toContain("was reviewed again");
    expect(w.files(w.origin, "lazyass/feat")).not.toContain("old.txt");
  });

  test("the usage text lists it, and an unknown recipe is refused", async () => {
    const w = tidy();
    expect((await w.cli([])).err).toContain("--recipe quick|bugfix|cleanup|feature");
    expect((await w.cli(["start", "--recipe", "huge", "x"])).err).toContain('No recipe "huge"');
  });
});

/** Starts, waits for the hanging agent, checks the status, kills the run and runs it again. */
async function killAndRun(scenario: object, step: string) {
  const w = tidy(scenario);
  await w.cli(["start", "--name", "feat", "remove what nobody reads"]);
  const pid = join(w.scenario, "child.pid");
  await until(() => existsSync(pid) && readFileSync(pid, "utf8"), 150_000);
  expect((await w.cli(["status", "feat"])).out).toStartWith(`[feat] running: ${step}\nRecipe: cleanup`);
  await killTree(w.state().pid);
  await until(async () => (await w.cli(["status", "feat"])).out.includes("dead"));
  expect((await w.cli(["run", "feat"])).out).toBe("[feat] done: https://github.example/pr/1");
  return w;
}

describe.concurrent("cleanup resume", () => {
  const hang = { write: { "wip.txt": "half" }, hang: true };

  test("killed while listing what to remove", async () => {
    const w = await killAndRun({ removals: [{ hang: true }] }, "listing what to remove");
    expect(agents(w)).toEqual(["dispatcher", "explorer", "explorer", "builder", "builder", "reviewer"]);
  });

  test("killed while writing the missing tests", async () => {
    const w = await killAndRun({ build: [hang, tests, removal] }, "writing missing tests");
    expect(agents(w)).toEqual(["dispatcher", "explorer", "builder", "builder", "builder", "reviewer"]);
    expect(of(w, "builder")[1].prompt).toContain("write only the missing tests");
    expect(w.files(w.origin, "lazyass/feat")).toContain("wip.txt");
  });

  test("killed during the removal", async () => {
    const w = await killAndRun({ build: [tests, hang, removal] }, "removing");
    // The tests are not written again.
    expect(agents(w)).toEqual(["dispatcher", "explorer", "builder", "builder", "builder", "reviewer"]);
    expect(of(w, "builder")[2].prompt).toContain("remove what is listed");
    expect(w.files(w.origin, "lazyass/feat")).toContain("wip.txt");
  });

  test("killed during the review", async () => {
    const w = await killAndRun({ review: [{ hang: true }] }, "review, round 1");
    // Neither the tests nor the removal is done again.
    expect(agents(w)).toEqual(["dispatcher", "explorer", "builder", "builder", "reviewer", "reviewer"]);
  });
});
