import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";

import { claudeArgs } from "../src/agents/adapter.ts";
import { denyRules, matches } from "../src/patterns.ts";
import { cleanup, REPO, sh, toml, world, write } from "./helpers.ts";

setDefaultTimeout(120_000);
afterAll(cleanup);

test("the claude argv", () => {
  const permissions = {
    tools: ["Read", "Bash"],
    allow: ["Read(./**)", "Bash(bun test)"],
    deny: ["Bash(git push:*)", "Read(./secret.txt)"],
  };
  expect(claudeArgs("standard", "medium", permissions)).toEqual([
    "-p",
    "--model",
    "sonnet",
    "--effort",
    "medium",
    "--setting-sources",
    "",
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--no-session-persistence",
    "--permission-mode",
    "dontAsk",
    "--tools",
    "Read,Bash",
    "--allowedTools",
    "Read(./**)",
    "Bash(bun test)",
    "--disallowedTools",
    "Bash(git push:*)",
    "Read(./secret.txt)",
    "--output-format",
    "stream-json",
    "--verbose",
  ]);
  expect(claudeArgs("strong", "high", permissions)).toContain("opus");
  expect(claudeArgs("max", "high", permissions)).toContain("fable");
});

test("off-limits patterns", () => {
  const yes: [string, string][] = [
    ["a/b/.env", ".env"],
    [".env.local", ".env*"],
    ["db/x/y", "db/**"],
    ["db/x", "db"],
    ["a/secrets/k", "secrets"],
    ["Secrets/K", "secrets/**"],
  ];
  const no: [string, string][] = [
    ["src/db/x", "db/**"],
    ["env", ".env"],
    ["a/b.ts", "a/*.js"],
  ];
  for (const [path, pattern] of yes) expect([path, pattern, matches(path, pattern)]).toEqual([path, pattern, true]);
  for (const [path, pattern] of no) expect([path, pattern, matches(path, pattern)]).toEqual([path, pattern, false]);
  expect(denyRules([".env"])).toContain("Read(./**/.env)");
  expect(denyRules(["db/dump"])).toEqual([
    "Read(./db/dump)",
    "Edit(./db/dump)",
    "Read(./db/dump/**)",
    "Edit(./db/dump/**)",
  ]);
});

describe.concurrent("start", () => {
  test("takes the project from the current folder, the request from stdin, and makes a name", async () => {
    const w = world();
    mkdirSync(join(w.project, "src"));
    const r = await w.cli(["start", "-"], {
      cwd: join(w.project, "src"),
      stdin: `Add the "feature" $now, don't break it\n`,
    });
    expect(r.err).toBe("");
    const name = "add-the-feature-now-don-t-break-it";
    expect(r.out).toStartWith(`[${name}] started in `);
    expect(w.state(name).request).toBe(`Add the "feature" $now, don't break it`);
    expect(realpathSync.native(w.state(name).project)).toBe(realpathSync.native(w.project));
    expect((await w.cli(["status", name, "--wait"])).out).toStartWith(`[${name}] done`);
  });

  test("names a request without Latin letters after the date and time, and keeps its words", async () => {
    const w = world();
    const words = "добави сортиране, „по дата“";
    const r = await w.cli(["start", words]);
    expect([r.err, r.code]).toEqual(["", 0]);
    const name = /^\[(request-\d{8}-\d{6})\] started in /.exec(r.out)?.[1];
    expect(name).toBeDefined();
    expect(w.state(name).request).toBe(words);
    expect((await w.cli(["status", name!, "--wait"])).out).toStartWith(`[${name}] done`);
    // Digits alone name nothing, and Windows has no files with a name such as "con".
    const { out: digits } = await w.cli(["start", "добави 2 бутона"]);
    const { out: kept } = await w.cli(["start", "Con"]);
    for (const out of [digits, kept]) expect(out).toMatch(/^\[request-\d{8}-\d{6}(-\d)?\] started in /);
    // Only a missing name is made up.
    expect((await w.cli(["start", "--name", "", words])).err).toStartWith('Invalid feature name ""');
    expect((await w.cli(["start", "--name", "сортиране", words])).err).toStartWith("Invalid feature name");
  });

  test("takes a project by path or as a folder next to the clone", async () => {
    const w = world();
    const clone = join(w.root, "lazyass");
    for (const d of ["factory/src", "factory/agents", "factory/recipes"])
      cpSync(join(REPO, d), join(clone, d), { recursive: true });
    const byName = await w.cli(["start", "--name", "one", "--project", "project", "add it"], { cwd: w.root, clone });
    expect(byName.err).toBe("");
    const byPath = await w.cli(["start", "--name", "two", "--project", w.project, "add it"], { cwd: w.root });
    expect(byPath.err).toBe("");
    for (const name of ["one", "two"])
      expect((await w.cli(["status", name, "--wait"])).out).toStartWith(`[${name}] done`);
    expect((await w.cli(["start", "--project", "nope", "add it"], { cwd: w.root })).err).toContain('No project "nope"');
  });

  test("refuses what it can't do safely", async () => {
    const w = world();
    const fails = async (args: string[], message: string) => {
      const r = await w.cli(["start", ...args]);
      expect(r.code).toBe(1);
      expect(r.err).toContain(message);
    };
    await fails(["--name", "../x", "add it"], "Invalid feature name");
    await fails(["--name", "Feat", "add it"], "Invalid feature name");
    await fails([], "What should be done?");
    const config = async (value: unknown, message: string) => {
      write(w.project, { ".lazyass/config.toml": typeof value === "string" ? value : toml(value as object) });
      await fails(["--name", "feat", "add it"], message);
    };
    await config({ check: ["x"], copy: ["../.env"] }, "inside the project");
    await config({ check: ["x"], copy: ["/etc/passwd"] }, "inside the project");
    await config({ check: ["x"], offlimits: [] }, 'unknown key "offlimits"');
    for (const quickCheck of ["", "  ", 3, ["x"]])
      await config({ check: ["x"], quickCheck }, '"quickCheck" must be a non-empty string');
    await config({ check: [] }, "at least one command");
    await config({ check: "bun test" }, "array");
    await config('check = ["x"]\noffLimits = [*.sql]', "not valid TOML");
    await config('[verify]\nmap = "docs"\nstart = "x"\ncheck = ["x"]', 'unknown key "verify.check"');
    cpSync(join(w.project, ".gitignore"), join(w.root, "plain", "x"), { recursive: true });
    const none = await w.cli(["start", "add it"], { cwd: join(w.root, "plain") });
    expect(none.err).toContain("not in a git repository");
    Bun.spawnSync(["git", "rm", "-q", "-f", ".lazyass/config.toml"], { cwd: w.project });
    await fails(["add it"], 'check = ["bun test"]');
    expect(existsSync(join(w.home, "features", "feat"))).toBe(false);
    expect((await w.cli(["status"])).out).toBe("No features yet.");
  });

  test("refuses a project that can't get a pull request, before it creates anything", async () => {
    const w = world();
    const refused = async (message: string, env = {}) => {
      const r = await w.cli(["start", "--name", "feat", "add it"], { env });
      expect([r.code, r.out, r.err]).toEqual([1, "", message]);
      expect(existsSync(join(w.home, "features"))).toBe(false);
      expect(sh(w.project, "git", "branch", "--list", "lazyass/*")).toBe("");
    };
    let git = dirname(Bun.which("git")!);
    if (process.platform !== "win32") {
      git = join(w.root, "only-git"); // gh may be in the same folder as the real one
      mkdirSync(git);
      symlinkSync(Bun.which("git")!, join(git, "git"));
    }
    await refused(
      "[feat] not started: gh is not on PATH. Install it from https://cli.github.com, then: gh auth login",
      {
        PATH: git,
      },
    );
    const auth = (why: string) =>
      `[feat] not started: gh can't use GitHub: ${why} Check your connection, or log in with: gh auth login`;
    write(w.scenario, { "gh-auth": "You are not logged into any GitHub hosts. To log in, run: gh auth login\n" });
    await refused(auth("You are not logged into any GitHub hosts. To log in, run: gh auth login."));
    // Offline, gh's text blames the token. Only its JSON has the real reason.
    write(w.scenario, {
      "gh-auth":
        "github.com\n  X Failed to log in to github.com account me (keyring)\n  - The token in keyring is invalid.\n",
      "gh-auth-error": 'Get "https://api.github.com/": dial tcp: lookup api.github.com: no such host',
    });
    await refused(auth('Get "https://api.github.com/": dial tcp: lookup api.github.com: no such host.'));
    sh(w.project, "git", "remote", "remove", "origin");
    await refused(
      '[feat] not started: the project has no "origin" remote to open a pull request on. Add it with: git remote add origin <url>',
    );
  });

  test("works with a gh that has no --active", async () => {
    const w = world();
    write(w.scenario, { "gh-old": "" });
    expect(await w.feature()).toStartWith("[feat] done");
  });

  test("never touches a folder or branch it did not make", async () => {
    const w = world();
    write(w.home, { "worktrees/feat/notes.txt": "mine" });
    expect((await w.cli(["start", "--name", "feat", "x"])).err).toContain("already exists. Remove it, or pick another");
    expect(existsSync(join(w.worktree(), "notes.txt"))).toBe(true);

    // A start killed just before it made the branch, which the user then made.
    const base = sh(w.project, "git", "rev-parse", "main");
    write(w.home, { "features/other/starting": `${base}\n${w.project}` });
    sh(w.project, "git", "checkout", "-q", "-b", "lazyass/other");
    sh(w.project, "git", "commit", "-q", "--allow-empty", "-m", "user work");
    sh(w.project, "git", "checkout", "-q", "main");
    expect((await w.cli(["start", "--name", "other", "x"])).err).toContain("[other] already exists");
    expect(sh(w.project, "git", "log", "-1", "--format=%s", "lazyass/other")).toBe("user work");
  });

  test("install links the skill and never overwrites", async () => {
    const w = world();
    const at = (name: string) => ({ env: { HOME: join(w.root, name), USERPROFILE: join(w.root, name) } });
    const first = await w.cli(["install"], at("me"));
    expect(first.out).toContain("bun link");
    expect(existsSync(join(w.root, "me", ".claude", "skills", "factory", "SKILL.md"))).toBe(true);
    expect((await w.cli(["install"], at("me"))).out).toContain("Already installed");
    write(w.root, { "other/.claude/skills/factory/SKILL.md": "mine" });
    const refused = await w.cli(["install"], at("other"));
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("already exists");
  });
});
