// What must never reach GitHub.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";

import { cleanup, CONFIG, world, write } from "./helpers.ts";

const good = { write: { "feature.txt": "done" }, commit: true };
const cases: [string, object, string][] = [
  [
    "an off-limits file",
    { steps: [good, { write: { "secrets/key.txt": "k" }, commit: true }] },
    "secrets/key.txt (off limits)",
  ],
  [
    "an off-limits file, uncommitted",
    { steps: [good, { write: { "secrets/key.txt": "k" } }] },
    "secrets/key.txt (off limits)",
  ],
  [
    ".lazyass/config.toml",
    { steps: [good, { write: { ".lazyass/config.toml": 'check = ["true"]' }, commit: true }] },
    ".lazyass/config.toml (off limits)",
  ],
  [
    "the config by another case of its name, which is the same file on Windows",
    { steps: [good, { write: { ".LAZYASS/Config.toml": "check = []" }, commit: true }] },
    "(off limits)",
  ],
  [
    "the config of an older project",
    { steps: [good, { write: { "lazyass.toml": "check = []" }, commit: true }] },
    "lazyass.toml (off limits)",
  ],
  [
    "feature state",
    { steps: [good, { write: { ".lazyass/progress.md": "x" }, commit: true }] },
    ".lazyass/progress.md (feature state)",
  ],
  ["a git-ignored file", { steps: [good, { write: { ".env": "KEY=1" }, commit: true }] }, ".env (git-ignored)"],
  [
    "a git-ignored file after un-ignoring it",
    { steps: [good, { write: { ".gitignore": "", ".env": "KEY=1" }, commit: true }] },
    ".env (git-ignored)",
  ],
  [
    "a file removed by a later commit",
    { steps: [{ write: { ".env": "KEY=1" }, commit: true }, { delete: [".env"], commit: true }, good] },
    ".env (git-ignored)",
  ],
  [
    "a copied file",
    { steps: [good, { write: { "players.json": "[1]" }, commit: true }] },
    "players.json (brought in by copy)",
  ],
];

setDefaultTimeout(120_000);
afterAll(cleanup);

describe.concurrent("nothing is pushed after", () => {
  test.each(cases)("%s", async (_, build, reason) => {
    const w = world({ config: { ...CONFIG, copy: ["players.json"] }, scenario: { build: [build] } });
    write(w.project, { "players.json": "[]" }); // untracked and not ignored
    const out = await w.feature();
    expect(out).toStartWith("[feat] stuck: The Builder touched forbidden files:");
    expect(out).toContain(reason);
    expect(w.remoteBranch()).toBe("");
    expect(w.gh()).toHaveLength(0);
  });

  test("a failed Builder that committed a secret", async () => {
    const w = world({
      scenario: { build: [{ write: { "secrets/key.txt": "k" }, commit: true, fail: "usage limit" }] },
    });
    expect(await w.feature()).toContain("secrets/key.txt");
    expect(w.remoteBranch()).toBe("");
  });
});
