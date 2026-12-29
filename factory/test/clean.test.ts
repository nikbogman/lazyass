import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { killTree } from "../src/process.ts";
import { lockFile } from "../src/state.ts";
import { cleanup, REPO, running, sh, until, world, write } from "./helpers.ts";

setDefaultTimeout(120_000);
afterAll(cleanup);

type World = ReturnType<typeof world>;
const head = (w: World) => sh(w.project, "git", "rev-parse", "lazyass/feat");
const pr = (w: World, state: string, headRefOid = head(w)) =>
  write(w.scenario, { "pr.json": JSON.stringify({ state, headRefOid }) });
const clean = async (w: World) => {
  const r = await w.cli(["clean"]);
  expect(r).toMatchObject({ code: 0, err: "" });
  return r.out;
};
const CLEANED = "[feat] cleaned: the pull request is merged.\nFreed less than 1 MB.";
const worktreeOf = (w: World) => realpathSync.native(w.worktree()); // as lazyass prints it
const branches = (w: World) => sh(w.project, "git", "branch", "--list", "lazyass/*");

function expectCleaned(w: World) {
  expect(existsSync(w.worktree())).toBe(false);
  expect(branches(w)).toBe("");
  expect(sh(w.project, "git", "worktree", "list").split("\n")).toHaveLength(1);
  expect(w.state().status).toBe("done");
}

describe.concurrent("clean", () => {
  test("removes a merged feature's worktree and branch, and keeps its record", async () => {
    // copy and setup leave untracked files, which don't count as work.
    const setup = `bun -e "await Bun.write('made.txt', 'x')"`;
    const w = world({ config: { check: ["bun check.ts"], copy: [".env"], setup: [setup] } });
    write(w.project, { ".env": "KEY=1" });
    expect(await clean(w)).toBe("Nothing to clean.");
    await w.feature();
    expect(existsSync(join(w.worktree(), "made.txt"))).toBe(true);
    // A link out of the worktree is removed, not what it points to.
    write(w.root, { "outside/keep.txt": "keep" });
    mkdirSync(join(w.worktree(), "local"));
    symlinkSync(join(w.root, "outside"), join(w.worktree(), "local", "link"), "junction");
    pr(w, "MERGED");

    expect(await clean(w)).toBe(CLEANED);

    expectCleaned(w);
    expect(w.gh().at(-1).args).toEqual(["pr", "view", "https://github.example/pr/1", "--json", "state,headRefOid"]);
    expect(existsSync(join(w.root, "outside", "keep.txt"))).toBe(true);
    const dir = join(w.home, "features", "feat");
    expect(readFileSync(join(dir, "feature-state", "request.md"), "utf8")).toContain("add the feature");
    expect(w.log().length).toBeGreaterThan(0);
    const { out } = await w.cli(["status", "feat"]);
    expect(out).toStartWith("[feat] done: https://github.example/pr/1");
    expect(out).not.toMatch(/^(Worktree|Branch):/m);

    expect(await clean(w)).toBe("Nothing to clean.");
    expect((await w.cli(["cancel", "feat"])).out).toBe("[feat] is done and cleaned up: nothing to cancel.");
    expect(w.state().status).toBe("done");
    expect((await w.cli(["clean", "feat"])).code).toBe(1);
  });

  test("killed halfway, it has already said what it removed", async () => {
    const w = world();
    for (const [i, name] of ["a", "b"].entries()) {
      const feature = w.own(name);
      write(w.root, { [`scenario-${name}/gh-number`]: String(i + 1) });
      await feature.start();
      expect(await feature.run("status", name, "--wait")).toStartWith(`[${name}] done`);
      const headRefOid = sh(w.project, "git", "rev-parse", `lazyass/${name}`);
      write(w.scenario, { [`pr-${i + 1}.json`]: JSON.stringify({ state: "MERGED", headRefOid }) });
    }
    write(w.scenario, { "view-gate": "/pr/2" });
    const p = Bun.spawn([process.execPath, join(REPO, "factory", "src", "cli.ts"), "clean"], {
      cwd: w.project,
      env: w.env,
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
    });
    await w.atGate("view");
    await killTree(p.pid);
    rmSync(join(w.scenario, "view-gate"));
    expect((await new Response(p.stdout).text()).trim()).toBe("[a] cleaned: the pull request is merged.");
    expect([existsSync(w.worktree("a")), existsSync(w.worktree("b"))]).toEqual([false, true]);
  });

  test("leaves a feature alone that is not merged or not safe to remove", async () => {
    const w = world();
    await w.feature();
    const merged = head(w);
    const skips = async (why: string) => {
      expect(await clean(w)).toBe(`[feat] skipped: ${why}`);
      expect(existsSync(join(w.worktree(), "feature.txt"))).toBe(true);
      expect(branches(w)).toContain("lazyass/feat");
    };
    pr(w, "OPEN");
    await skips("its pull request is still open.");
    pr(w, "CLOSED");
    await skips("its pull request was closed without merging. To remove it: lazyass cancel feat.");

    pr(w, "MERGED");
    write(w.scenario, { "gh-fails": "" });
    await skips("gh pr view failed: gh: not logged in");
    rmSync(join(w.scenario, "gh-fails"));

    const held = lockFile(join(w.home, "features", "feat", "lock.db"), 1000)!;
    await skips("it is running.");
    held.close();

    write(w.worktree(), { "mine.txt": "my notes" });
    await skips(`uncommitted files in ${worktreeOf(w)}: mine.txt.`);
    rmSync(join(w.worktree(), "mine.txt"));
    writeFileSync(join(w.worktree(), "check.ts"), "changed");
    await skips(`uncommitted files in ${worktreeOf(w)}: check.ts.`);

    const commits = "branch lazyass/feat has commits that are not in the merged pull request.";
    sh(w.worktree(), "git", "commit", "-qam", "my own fix");
    await skips(commits);
    // The same commit, but only the worktree's detached HEAD has it.
    sh(w.worktree(), "git", "checkout", "-q", "--detach");
    sh(w.project, "git", "branch", "-f", "lazyass/feat", merged);
    pr(w, "MERGED", merged);
    await skips(commits);
    // A pull request head that can't be found proves nothing.
    sh(w.worktree(), "git", "checkout", "-q", "lazyass/feat");
    pr(w, "MERGED", "1".repeat(40));
    await skips(commits);
  });

  test("a stuck feature merged by the user is done, also when its pull request got more commits", async () => {
    const w = world({ scenario: { build: Array(3).fill({ write: { "feature.txt": "bad" }, commit: true }) } });
    expect(await w.feature()).toStartWith("[feat] stuck: ");
    // Not every stuck feature has `blocked`: a run that crashed has only the reason.
    const { blocked, ...state } = w.state();
    expect(blocked).toStartWith("Checks still fail");
    write(join(w.home, "features", "feat"), { "state.json": JSON.stringify(state) });
    const other = join(w.root, "other");
    sh(w.root, "git", "clone", "-q", "-b", "lazyass/feat", w.origin, other);
    const id = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
    sh(other, "git", ...id, "commit", "-q", "--allow-empty", "-m", "fixed on GitHub");
    sh(other, "git", "push", "-q", "origin", "lazyass/feat");
    pr(w, "MERGED", sh(other, "git", "rev-parse", "HEAD"));

    expect(await clean(w)).toBe(CLEANED);

    expectCleaned(w);
    expect(w.state().blocked).toBe(blocked); // nobody finished the work, so it still tells
    expect((await w.cli(["status"])).out).toBe("[feat] done: https://github.example/pr/1");
  });

  test("one feature's trouble doesn't stop the others", async () => {
    const w = world();
    await w.feature();
    pr(w, "MERGED");
    write(join(w.home, "features"), { "broken/state.json": "{" });
    const lines = (await clean(w)).split("\n");
    expect(lines[0]).toStartWith("[broken] skipped: ");
    expect(lines.slice(1).join("\n")).toBe(CLEANED);
  });

  test("a copied file that was edited is not thrown away", async () => {
    const w = world({ config: { check: ["bun check.ts"], copy: [".env"] } });
    write(w.project, { ".env": "KEY=1" });
    await w.feature();
    pr(w, "MERGED");
    write(w.worktree(), { ".env": "KEY=mine" });
    expect(await clean(w)).toBe(`[feat] skipped: uncommitted files in ${worktreeOf(w)}: .env.`);
    write(w.worktree(), { ".env": "KEY=1" });
    expect(await clean(w)).toBe(CLEANED);
  });

  test("a cancel meanwhile waits, and kills nothing that has the old run's pid now", async () => {
    const w = world();
    await w.feature();
    pr(w, "OPEN");
    const bystander = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1000)"], { windowsHide: true });
    try {
      write(join(w.home, "features"), { "feat/state.json": JSON.stringify({ ...w.state(), pid: bystander.pid }) });
      write(w.scenario, { "view-gate": "" });
      const cleaning = clean(w);
      await until(() => existsSync(join(w.scenario, "at-view")));
      const cancelling = w.cli(["cancel", "feat"]);
      await Bun.sleep(2000); // long enough for it to try the lock
      rmSync(join(w.scenario, "view-gate"));
      expect(await cleaning).toContain("still open");
      expect((await cancelling).out).toContain("[feat] cancelled.");
      expect(running(bystander.pid)).toBe(true);
    } finally {
      bystander.kill();
    }
  });

  // Elsewhere a folder in use can be removed.
  test.skipIf(process.platform !== "win32")("finishes a removal that a program was in the way of", async () => {
    const w = world();
    await w.feature();
    pr(w, "MERGED");
    const busy = join(w.worktree(), "local");
    mkdirSync(busy);
    const p = Bun.spawn([process.execPath, "-e", "console.log(1); setInterval(() => {}, 1000)"], {
      cwd: busy,
      stdout: "pipe",
      windowsHide: true,
    });
    try {
      await p.stdout.getReader().read();
      const out = await clean(w);
      expect(out).toStartWith("[feat] not finished: ");
      expect(out).not.toContain("Freed");
      expect((await w.cli(["status", "feat"])).out).toContain("\nWorktree: ");
      expect(branches(w)).toContain("lazyass/feat");
    } finally {
      p.kill();
      await p.exited;
    }
    expect(await clean(w)).toBe(CLEANED);
    expectCleaned(w);
  });
});
