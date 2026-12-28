import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";

import { claudeArgs } from "../src/agents/adapter.ts";
import { denyRules, matches } from "../src/git.ts";
import { cleanup, REPO, toml, world, write } from "./helpers.ts";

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
    "json",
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
      write(w.project, { "lazyass.toml": typeof value === "string" ? value : toml(value as object) });
      await fails(["--name", "feat", "add it"], message);
    };
    await config({ check: ["x"], copy: ["../.env"] }, "inside the project");
    await config({ check: ["x"], copy: ["/etc/passwd"] }, "inside the project");
    await config({ check: ["x"], offlimits: [] }, 'unknown key "offlimits"');
    await config({ check: [] }, "at least one command");
    await config({ check: "bun test" }, "array");
    await config('check = ["x"]\noffLimits = [*.sql]', "not valid TOML");
    await config('[verify]\nmap = "docs"\nstart = "x"\ncheck = ["x"]', 'unknown key "verify.check"');
    cpSync(join(w.project, ".gitignore"), join(w.root, "plain", "x"), { recursive: true });
    const none = await w.cli(["start", "add it"], { cwd: join(w.root, "plain") });
    expect(none.err).toContain("not in a git repository");
    Bun.spawnSync(["git", "rm", "-q", "-f", "lazyass.toml"], { cwd: w.project });
    await fails(["add it"], 'check = ["bun test"]');
    expect(existsSync(join(w.home, "features", "feat"))).toBe(false);
    expect((await w.cli(["status"])).out).toBe("No features yet.");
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
