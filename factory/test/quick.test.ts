import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, CONFIG, sh, toml, world, write } from "./helpers.ts";

setDefaultTimeout(120_000);
afterAll(cleanup);

describe.concurrent("quick", () => {
  test("a file named like a commit doesn't confuse git", async () => {
    const w = world({
      scenario: { build: [{ write: { "feature.txt": "done", HEAD: "x", "HEAD..FETCH_HEAD": "x" }, commit: true }] },
    });
    expect(await w.feature()).toStartWith("[feat] done: https://github.example/pr/1");
    expect(w.files(w.origin, "lazyass/feat")).toContain("HEAD");
    const headRefOid = sh(w.origin, "git", "rev-parse", "lazyass/feat");
    write(w.scenario, { "pr.json": JSON.stringify({ state: "OPEN", headRefOid }) });
    expect((await w.cli(["update", "feat"])).out).toContain("has not moved");
  });

  test("request to pull request, main checkout untouched", async () => {
    const w = world({
      config: { ...CONFIG, setup: ["bun setup.ts"], copy: [".env", "local", "players.json"] },
      files: {
        // Setup rewrites a tracked file and makes an untracked one; neither belongs in the pull request.
        "setup.ts": `await Bun.write("check.ts", (await Bun.file("check.ts").text()) + "\\n"); await Bun.write("generated.txt", "x");`,
      },
    });
    write(w.project, { ".env": "KEY=1", "local/a/player.json": "{}", "players.json": "[]" });
    writeFileSync(join(w.project, ".gitignore"), ".env\nlocal/\n# uncommitted work\n");
    write(w.project, { "staged.txt": "s" });
    sh(w.project, "git", "add", "staged.txt");
    const snapshot = () => [
      sh(w.project, "git", "status", "--porcelain"),
      sh(w.project, "git", "rev-parse", "HEAD"),
      sh(w.project, "git", "stash", "list"),
    ];
    const before = snapshot();

    const out = await w.feature(`add the "rating" sort & filter`, ["--context", "we talked about stars"]);

    expect(out).toStartWith("[feat] done: https://github.example/pr/1");
    expect((await w.cli(["status"])).out).toBe("[feat] done: https://github.example/pr/1");
    expect(snapshot()).toEqual(before);
    const tree = w.files(w.origin, "lazyass/feat");
    expect(tree.sort()).toEqual([".gitignore", "check.ts", "feature.txt", "lazyass.toml", "setup.ts"]);
    // Only code is pushed: no commit, not even a removed one, holds the request or its context.
    expect(sh(w.origin, "git", "log", "--format=", "--name-only", "main..lazyass/feat")).toBe("feature.txt");
    expect(sh(w.origin, "git", "log", "-p", "main..lazyass/feat")).not.toContain("we talked about stars");
    expect(w.gh()[0].body).not.toContain("we talked about stars");
    const request = readFileSync(join(w.worktree(), ".lazyass", "request.md"), "utf8");
    expect(request).toContain(`add the "rating" sort & filter`);
    expect(request).toContain("# Context from the chat (not the user's words)\n\nwe talked about stars");

    const [pr] = w.gh();
    expect(pr.args.slice(0, 6)).toEqual(["pr", "create", "--head", "lazyass/feat", "--base", "main"]);
    expect(pr.args).not.toContain("--draft");
    for (const part of [
      "## Goal\nAdd the feature",
      "## What changed",
      "## Assumptions\nNone",
      "`bun check.ts`",
      "bun dev",
      "bun ship",
    ])
      expect(pr.body).toContain(part);

    const [dispatcher, builder] = w.calls();
    expect([dispatcher.agent, dispatcher.level, dispatcher.effort]).toEqual(["dispatcher", "strong", "high"]);
    expect([builder.agent, builder.level, builder.effort]).toEqual(["builder", "standard", "medium"]);
    expect(dispatcher.permissions.tools).not.toContain("Bash");
    expect(dispatcher.permissions.allow).toContain("Edit(./.lazyass/spec.md)");
    expect(dispatcher.permissions.allow).not.toContain("Edit(./**)");
    expect(builder.permissions.allow).toContain("Bash(bun check.ts)");
    // Each of these let a real agent read files outside the worktree.
    for (const leak of ["Glob", "Grep", "Bash(git commit:*)", "Bash(git diff:*)"])
      for (const agent of [dispatcher, builder]) expect(agent.permissions.allow).not.toContain(leak);
    for (const rule of [
      "Read(./.env)",
      "Edit(./.env)",
      "Read(./secrets/**)",
      "Edit(./lazyass.toml)",
      "Read(./local/**)",
      "Bash(git push:*)",
      "Bash(git *--ou*)",
      "Bash(git *--pa*)",
    ])
      expect(builder.permissions.deny).toContain(rule);
    expect(
      w
        .log()
        .filter((e) => e.agent)
        .map((e) => [e.agent, e.model, typeof e.durationMs, e.costUsd]),
    ).toEqual([
      ["dispatcher", "fake", "number", 0],
      ["builder", "fake", "number", 0],
    ]);
  });

  test("an incomplete spec is retried once", async () => {
    const w = world({ scenario: { dispatch: ["incomplete"] } });
    expect(await w.feature()).toStartWith("[feat] done");
    expect(w.calls()[1].prompt).toContain("Section ## Goal is missing or empty.");
  });

  test("an incomplete spec twice is stuck", async () => {
    const w = world({ scenario: { dispatch: ["incomplete", "incomplete"] } });
    expect(await w.feature()).toContain("[feat] stuck: The Dispatcher's spec.md was rejected twice. Section ## Goal");
    expect(w.calls().map((c) => c.agent)).toEqual(["dispatcher", "dispatcher"]);
    expect(w.remoteBranch()).toBe("");
  });

  test("a dispatcher question waits for an answer, with the question shown", async () => {
    const w = world({ scenario: { dispatch: ["question"] } });
    const out = await w.feature();
    expect(out).toContain("[feat] waiting for an answer: Delete the old scores too? Recommended: no");
    expect(w.calls()).toHaveLength(1);
    expect(w.gh()).toHaveLength(0);
  });

  test("a failing check gets a second, stronger attempt with the output", async () => {
    const w = world({ scenario: { build: [{ write: { "feature.txt": "half" }, commit: true }] } });
    expect(await w.feature()).toStartWith("[feat] done");
    const [, first, second] = w.calls();
    expect([first.level, second.level]).toEqual(["standard", "strong"]);
    expect(first.prompt).not.toContain("CHECK SAYS");
    expect(second.prompt).toContain("CHECK SAYS: not done");
  });

  test("three failures are stuck with a draft pull request", async () => {
    const bad = (n: number) => ({ write: { "feature.txt": `try ${n}` } }); // uncommitted: the script commits it
    const w = world({ scenario: { build: [bad(1), bad(2), bad(3)] } });
    const out = await w.feature();
    expect(out).toStartWith("[feat] stuck: Checks still fail after 3 attempts.");
    expect(out).toContain("Pull request: https://github.example/pr/1");
    expect(w.calls()).toHaveLength(4);
    expect(w.gh()[0].args).toContain("--draft");
    expect(w.gh()[0].body).toContain("Checks still fail");
    expect(w.gh()[0].body).not.toContain("CHECK SAYS");
    expect(sh(w.origin, "git", "show", "lazyass/feat:feature.txt")).toBe("try 3");
    expect(w.files(w.origin, "lazyass/feat")).not.toContain(".lazyass/spec.md");
    // It has its pull request: this handover did not fail.
    expect((await w.cli(["resume", "feat"])).out).toBe("[feat] is not paused: it is stuck.");
    expect((await w.cli(["steer", "feat", "use stars"])).err).toContain("Start a new feature");
  });

  test("a Builder that changes nothing is stuck", async () => {
    const w = world({ scenario: { build: [{ write: { ".lazyass/progress.md": "all good" } }] } });
    expect(await w.feature()).toContain("[feat] stuck: The Builder changed nothing");
    expect(w.gh()).toHaveLength(0);
    expect(w.remoteBranch()).toBe("");
  });

  test("a failed handover is shown, and resume retries it", async () => {
    const w = world();
    writeFileSync(join(w.scenario, "gh-fails"), "");
    const out = await w.feature();
    expect(out).toStartWith("[feat] stuck: Handover failed: gh pr create failed: gh: not logged in");
    expect(out).toContain("Fix the problem, then: lazyass resume feat");
    expect((await w.cli(["steer", "feat", "use stars"])).err).toBe(
      "[feat] is stuck and can't be steered. Fix the problem in `lazyass status feat`, then: lazyass resume feat",
    );
    Bun.spawnSync([process.execPath, "-e", `require("fs").rmSync(${JSON.stringify(join(w.scenario, "gh-fails"))})`]);
    expect((await w.cli(["resume", "feat"])).out).toBe("[feat] resumed.");
    expect((await w.cli(["status", "feat", "--wait"])).out).toStartWith("[feat] done: https://github.example/pr/1");
    expect(w.calls()).toHaveLength(2); // no agent ran again
  });

  test("the config is a snapshot taken at start", async () => {
    const w = world({ scenario: { build: [{ write: { "feature.txt": "half" } }] } });
    const changed = toml({ check: ["bun --version"], offLimits: [] });
    await w.cli(["start", "--name", "feat", "add the feature"]);
    writeFileSync(join(w.project, "lazyass.toml"), changed);
    expect((await w.cli(["status", "feat", "--wait"])).out).toStartWith("[feat] done");
    const [, first, second] = w.calls();
    expect(second.permissions).toEqual(first.permissions);
    expect(second.permissions.allow).not.toContain("Bash(bun --version)");
  });
});
