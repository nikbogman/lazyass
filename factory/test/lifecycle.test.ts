import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exec, killTree } from "../src/process.ts";
import { cleanup, running, sh, until, world } from "./helpers.ts";

const hangs = { write: { "wip.txt": "half done", ".env": "KEY=1" }, hang: true };

async function hanging(w: ReturnType<typeof world>) {
  expect((await w.cli(["start", "--name", "feat", "add the feature"])).out).toStartWith("[feat] started in ");
  const pidFile = join(w.scenario, "child.pid");
  return Number(await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8")));
}

setDefaultTimeout(120_000);
afterAll(cleanup);

test("a command line from the config runs as typed in a shell", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "la shell-"));
  try {
    writeFileSync(join(cwd, "my args.ts"), "console.log(JSON.stringify(process.argv.slice(2)))");
    const show = `"${process.execPath}" "${join(cwd, "my args.ts")}"`;
    const run = (line: string, timeoutMs = 60_000) => exec(line, { cwd, timeoutMs });
    const both = await run(`${show} "a b" "c&&d" && ${show} last`);
    expect(both).toMatchObject({ code: 0, err: "" });
    expect(both.out.trim().split(/\r?\n/)).toEqual(['["a b","c&&d"]', '["last"]']);
    expect(await run(`${show} && exit 3`)).toMatchObject({ code: 3 });
    // The whole tree is stopped, not only the shell.
    writeFileSync(join(cwd, "hang.ts"), "console.log(process.pid); setInterval(() => {}, 1000)");
    const hung = await run(`"${process.execPath}" hang.ts && echo never`, 3000);
    expect(hung).toMatchObject({ code: 124, err: "\ntimed out after 3s" });
    await until(() => !running(Number(hung.out)));
  } finally {
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5 });
  }
});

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

  test("a killed run is reported dead, and resume continues it once, in the background", async () => {
    const w = world({ scenario: { build: [hangs, { write: { "feature.txt": "done" }, commit: true, gate: "b" }] } });
    await hanging(w);
    await w.cli(["pause", "feat"]); // for the run that is about to die
    await killTree(w.state().pid);

    const out = await until(async () => {
      const o = (await w.cli(["status", "feat"])).out;
      return o.includes("dead") && o;
    });
    expect(out).toContain("[feat] dead: the run stopped unexpectedly. Continue with: lazyass resume feat");
    expect((await w.cli(["status", "feat", "--wait"])).out).toContain("dead");

    const both = await Promise.all([w.cli(["resume", "feat"]), w.cli(["resume", "feat"])]);
    expect(both.map((r) => r.out).sort()).toEqual(["[feat] is not paused: it is running.", "[feat] resumed."]);
    await w.atGate("b"); // resume returned before the work was done
    expect((await w.cli(["resume", "feat"])).out).toBe("[feat] is not paused: it is running.");
    w.go("b");
    expect((await w.cli(["status", "feat", "--wait"])).out).toStartWith("[feat] done: https://github.example/pr/1");
    expect(w.calls().map((c) => c.agent)).toEqual(["dispatcher", "builder", "builder"]);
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
