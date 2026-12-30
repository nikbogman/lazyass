// `start --level` and `level` in .lazyass/config.toml, through the real command with a fake agent.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { PLAN } from "./fake.ts";
import { cleanup, CONFIG, sh, world } from "./helpers.ts";

setDefaultTimeout(180_000);
afterAll(cleanup);

const commit = (path: string, text: string) => ({ write: { [path]: text }, commit: true });
const PLAN3 = `${PLAN}\n## Task 3: Show stars\nWrite stars.txt.\n`;
const BLOCKING = "## Blocking B1: part is empty\nIn part.txt: wrong. It breaks the spec.\n";
/** Two tasks, with a failed check, its retry, a blocking finding and its fix. */
const SCENARIO = {
  dispatch: ["feature"],
  build: [
    commit("feature.txt", "bad"),
    commit("feature.txt", "done"),
    commit("part.txt", "x"),
    commit("part.txt", "fixed"),
  ],
  review: [BLOCKING, "No findings\n"],
};
type World = ReturnType<typeof world>;
const levels = (w: World) => w.calls().map((c) => [c.agent, c.level]);
const all = (level: string) =>
  ["dispatcher", "planner", "builder", "builder", "builder", "reviewer", "builder", "reviewer"].map((a) => [a, level]);
const USUAL_IN_MAX = [
  ["dispatcher", "strong"],
  ["planner", "strong"],
  ["builder", "standard"],
  ["builder", "strong"], // the retry
  ["builder", "standard"],
  ["reviewer", "strong"],
  ["builder", "strong"], // the fix
  ["reviewer", "strong"],
];

describe.concurrent("level", () => {
  test("--level max runs every agent at max, also retries and fixes", async () => {
    const w = world({ scenario: SCENARIO });
    const out = await w.feature("add both parts", ["--level", "max"]);
    expect(out).toStartWith("[feat] done");
    expect(out).toContain("Level: max");
    expect(levels(w)).toEqual(all("max"));
    expect(w.calls()[0].prompt).toContain("## Chosen level");
    expect(w.gh()[0].body).not.toContain("Level:");
  });

  test("--level strong raises the standard agents and leaves the others", async () => {
    const w = world({ scenario: SCENARIO });
    expect(await w.feature("add both parts", ["--level", "strong"])).toStartWith("[feat] done");
    expect(levels(w)).toEqual(all("strong"));
  });

  test("level in .lazyass/config.toml does the same for a new feature", async () => {
    const w = world({ scenario: SCENARIO, config: { ...CONFIG, level: "max" } });
    const out = await w.feature();
    expect(out).toContain("Level: max");
    expect(levels(w)).toEqual(all("max"));
  });

  test("--level standard wins over a higher level in .lazyass/config.toml, and weakens no agent", async () => {
    const w = world({ scenario: SCENARIO, config: { ...CONFIG, level: "max" } });
    const out = await w.feature("add both parts", ["--level", "standard"]);
    expect(out).toContain("Level: standard");
    expect(levels(w)).toEqual(USUAL_IN_MAX);
  });

  test("without a chosen level status names none", async () => {
    const w = world();
    const out = await w.feature();
    expect(out).toStartWith("[feat] done");
    expect(out).not.toContain("Level:");
  });

  test("the level survives a pause, a change of direction and resume", async () => {
    const w = world({
      scenario: {
        dispatch: ["feature"],
        plan: [PLAN, PLAN3],
        build: [{ ...commit("feature.txt", "done"), gate: "a" }, commit("part.txt", "x"), commit("stars.txt", "x")],
      },
    });
    await w.cli(["start", "--name", "feat", "--level", "max", "add the feature"]);
    await w.atGate("a");
    await w.cli(["pause", "feat"]);
    w.go("a");
    expect((await w.cli(["status", "feat", "--wait"])).out).toStartWith("[feat] paused");
    await w.cli(["steer", "feat", "use golden stars"]);
    await w.cli(["resume", "feat"]);
    expect((await w.cli(["status", "feat", "--wait"])).out).toStartWith("[feat] done");
    expect(w.calls().map((c) => c.agent)).toEqual([
      "dispatcher",
      "planner",
      "builder",
      "dispatcher",
      "planner",
      "builder",
      "builder",
      "reviewer",
    ]);
    expect(w.calls().map((c) => c.level)).toEqual(Array(8).fill("max"));
  });

  test("an unknown --level is refused before anything is created", async () => {
    const w = world();
    for (const level of ["huge", ""]) {
      const r = await w.cli(["start", "--name", "feat", "--level", level, "add the feature"]);
      expect(r.code).toBe(1);
      expect(r.err).toContain(`No level "${level}": standard, strong, max.`);
    }
    expect(existsSync(join(w.home, "features"))).toBe(false);
    expect(sh(w.project, "git", "branch", "--list", "lazyass/*")).toBe("");
  });

  test("a bad level in .lazyass/config.toml is refused", async () => {
    for (const level of ["huge", "", 3]) {
      const w = world({ config: { ...CONFIG, level } });
      const r = await w.cli(["start", "--name", "feat", "add the feature"]);
      expect(r.code).toBe(1);
      expect(r.err).toContain(`.lazyass/config.toml: "level" must be one of: standard, strong, max`);
    }
  });

  test("the usage text lists --level", async () => {
    const r = await world().cli([]);
    expect(r.out + r.err).toContain("[--level standard|strong|max]");
  });
});
