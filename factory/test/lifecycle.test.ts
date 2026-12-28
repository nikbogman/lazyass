import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exec, killTree } from "../src/process.ts";
import { cleanup, REPO, running, sh, until, world, write } from "./helpers.ts";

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

  /** Starts a feature and stops at a git setting whose value is a shell command. */
  async function starting(w: ReturnType<typeof world>, key: string, then: string) {
    const [at, go] = ["at-git", "go-git"].map((f) => join(w.scenario, f).replaceAll("\\", "/"));
    sh(w.project, "git", "config", key, `touch '${at}'; while [ ! -e '${go}' ]; do sleep 0.1; done; ${then}`);
    const cmd = [process.execPath, join(REPO, "factory", "src", "cli.ts"), "start", "--name", "feat", "first"];
    const p = Bun.spawn(cmd, { cwd: w.project, env: w.env, stdout: "pipe", stderr: "pipe", windowsHide: true });
    await w.atGate("git");
    return p;
  }

  test("two starts for one name: the second is refused while the first is in its fetch", async () => {
    const w = world();
    const first = await starting(w, "remote.origin.uploadpack", "git-upload-pack");
    expect((await w.cli(["status"])).out).toBe("No features yet.");
    expect((await w.cli(["start", "--name", "feat", "second"])).err).toBe(
      "[feat] already exists. Pick another --name.",
    );
    w.go("git");
    expect(await first.exited).toBe(0);
    expect(w.state().request).toBe("first");
    expect((await w.cli(["status", "feat", "--wait"])).out).toStartWith("[feat] done");
  });

  test.each([
    ["fetch", "remote.origin.uploadpack", "git-upload-pack"],
    ["checkout of the worktree", "filter.slow.smudge", "cat"],
  ])("a start killed in its %s leaves the name free", async (_, key, then) => {
    const w = world();
    writeFileSync(join(w.project, ".git", "info", "attributes"), "check.ts filter=slow\n");
    await killTree((await starting(w, key, then)).pid);
    w.go("git");
    const left = existsSync(w.worktree());
    expect((await w.cli(["clean"])).out).toBe("Nothing to clean.");
    expect(existsSync(w.worktree())).toBe(left);
    const again = await w.cli(["start", "--name", "feat", "second"]);
    expect([again.err, again.code]).toEqual(["", 0]);
    expect((await w.cli(["status", "feat", "--wait"])).out).toStartWith("[feat] done");
    expect(w.state().request).toBe("second");
    expect(sh(w.project, "git", "worktree", "list").split("\n")).toHaveLength(2);
  });

  test("a start killed just after it saved keeps its worktree", async () => {
    const w = world();
    await w.feature();
    writeFileSync(join(w.home, "features", "feat", "starting"), w.project);
    expect((await w.cli(["start", "--name", "feat", "again"])).err).toContain("[feat] already exists");
    expect(existsSync(join(w.worktree(), "feature.txt"))).toBe(true);
  });

  test("a start that finds an older branch of that name leaves it alone, every time", async () => {
    const w = world();
    sh(w.project, "git", "branch", "lazyass/feat");
    for (let i = 0; i < 2; i++)
      expect((await w.cli(["start", "--name", "feat", "x"])).err).toContain("[feat] already exists");
    sh(w.project, "git", "rev-parse", "lazyass/feat");
  });

  test("a damaged state is named, and the other features are still shown", async () => {
    const w = world();
    await w.feature();
    write(join(w.home, "features"), { "broken/state.json": '{"name": "bro' });
    const r = await w.cli(["status"]);
    const file = join(realpathSync.native(w.home), "features", "broken", "state.json");
    expect(r).toEqual({
      code: 0,
      out: `[broken] can't be read: ${file}\n[feat] done: https://github.example/pr/1`,
      err: "",
    });
  });

  test("a cancel that did not finish: resume leaves the repository around the worktrees alone", async () => {
    const w = world({ scenario: { build: [hangs] } });
    write(w.home, { "dot.txt": "v1", ".gitignore": "worktrees/\nfeatures/\n" });
    const id = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
    sh(w.home, "git", "init", "-q");
    sh(w.home, "git", "add", "-A");
    sh(w.home, "git", ...id, "commit", "-qm", "dotfiles");
    write(w.home, { "dot.txt": "not committed" });
    await hanging(w);
    await w.cli(["pause", "feat", "--now"]);
    write(join(w.home, "features"), { "feat/state.json": JSON.stringify({ ...w.state(), phase: "check" }) });
    rmSync(join(w.worktree(), ".git"));

    // Even without the check in `run`, git doesn't find it.
    const git = Bun.spawnSync(
      [
        process.execPath,
        "-e",
        `console.log((await (await import(${JSON.stringify(join(REPO, "factory", "src", "git.ts"))})).gitTry(${JSON.stringify(realpathSync.native(w.worktree()))}, ["rev-parse", "--show-toplevel"])).code)`,
      ],
      { env: w.env, windowsHide: true },
    );
    expect(git.stdout.toString().trim()).toBe("128");

    await w.cli(["resume", "feat"]);
    expect((await w.cli(["status", "feat", "--wait"])).out).toStartWith("[feat] stuck: Its worktree is incomplete");
    expect(readFileSync(join(w.home, "dot.txt"), "utf8")).toBe("not committed");
    expect((await w.cli(["cancel", "feat"])).out).toContain("[feat] cancelled.");
    expect(existsSync(w.worktree())).toBe(false);
  });

  test("cancel closes an open pull request", async () => {
    const w = world();
    await w.feature();
    expect((await w.cli(["cancel", "feat"])).out).toContain("Closed https://github.example/pr/1.");
    expect(w.gh().at(-1).args).toEqual(["pr", "close", "https://github.example/pr/1"]);
    expect(existsSync(w.worktree())).toBe(false);
  });
});
