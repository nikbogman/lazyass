import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { killTree } from "../src/state.ts";
import { cleanup, running, sh, until, world } from "./helpers.ts";

const hangs = { write: { "wip.txt": "half done", ".env": "KEY=1" }, hang: true };

async function hanging(w: ReturnType<typeof world>) {
  expect((await w.cli(["start", "--name", "feat", "add the feature"])).out).toStartWith("[feat] started in ");
  const pidFile = join(w.scenario, "child.pid");
  return Number(await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8")));
}

setDefaultTimeout(120_000);
afterAll(cleanup);

describe.concurrent("lifecycle", () => {
  test("cancel stops the run and its children, and keeps unfinished work", async () => {
    const w = world({ scenario: { build: [hangs] } });
    const child = await hanging(w);
    expect((await w.cli(["status", "feat"])).out).toStartWith("[feat] running: build, attempt 1");
    expect((await w.cli(["run", "feat"])).err).toBe("[feat] is already running.");

    const out = (await w.cli(["cancel", "feat"])).out;

    expect(out).toBe("[feat] cancelled. The work is kept on branch lazyass/feat.");
    await until(() => !running(child));
    expect(existsSync(w.worktree())).toBe(false);
    expect(w.files(w.project, "lazyass/feat")).toContain("wip.txt");
    expect(readFileSync(join(w.home, "features", "feat", "feature-state", "request.md"), "utf8")).toContain(
      "add the feature",
    );
    expect(w.files(w.project, "lazyass/feat")).not.toContain(".env");
    expect(sh(w.project, "git", "worktree", "list").split("\n")).toHaveLength(1);
    expect((await w.cli(["status"])).out).toBe("[feat] cancelled");
    expect((await w.cli(["start", "--name", "feat", "again"])).err).toContain("[feat] already exists");
  });

  test("a killed run is reported dead, and run continues it", async () => {
    const w = world({ scenario: { build: [hangs] } });
    await hanging(w);
    await killTree(w.state().pid);

    const out = await until(async () => {
      const o = (await w.cli(["status", "feat"])).out;
      return o.includes("dead") && o;
    });
    expect(out).toContain("lazyass run feat");
    expect((await w.cli(["status", "feat", "--wait"])).out).toContain("dead");

    expect((await w.cli(["run", "feat"])).out).toBe("[feat] done: https://github.example/pr/1");
    expect(w.files(w.origin, "lazyass/feat")).toContain("wip.txt");
    expect(w.files(w.origin, "lazyass/feat")).not.toContain(".env");
  });

  test("cancel closes an open pull request", async () => {
    const w = world();
    await w.feature();
    expect((await w.cli(["cancel", "feat"])).out).toContain("Closed https://github.example/pr/1.");
    expect(w.gh().at(-1).args).toEqual(["pr", "close", "https://github.example/pr/1"]);
    expect(existsSync(w.worktree())).toBe(false);
  });
});
