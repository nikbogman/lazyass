// `lazyass start --from <name>`: a feature that builds on the branch of another one.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, commitToMain, sh, world, write } from "./helpers.ts";

setDefaultTimeout(180_000);
afterAll(cleanup);

type World = ReturnType<typeof world>;

const commit = (files: Record<string, string>) => ({ write: files, commit: true });
const done = commit({ "feature.txt": "done" });
const theirs = commit({ "feature.txt": "done", "theirs.txt": "x" });
const mine = commit({ "mine.txt": "x" });

const head = (w: World, name: string) => sh(w.project, "git", "rev-parse", `lazyass/${name}`);
const from = (other: string) => ["start", "--name", "new", "--from", other, "build on it"] as const;

/** Nothing of the feature `new` is there. */
function nothingLeft(w: World) {
  expect(existsSync(join(w.home, "features", "new"))).toBe(false);
  expect(existsSync(w.worktree("new"))).toBe(false);
  expect(sh(w.project, "git", "branch", "--list", "lazyass/new")).toBe("");
}

describe.concurrent("start --from", () => {
  test("starts at the other's last commit, without what it has not committed", async () => {
    const w = world();
    const other = w.own("other", { build: [{ steps: [theirs, { write: { "loose.txt": "x" } }], gate: "g" }] });
    const feat = w.own("new", { build: [mine] });
    await other.start();
    await other.atGate();
    expect(await feat.run(...from("other"))).toStartWith("[new] started");
    expect(w.state("new")).toMatchObject({ from: "other", base: "lazyass/other", baseSha: head(w, "other") });
    expect(existsSync(join(w.worktree("new"), "theirs.txt"))).toBe(true);
    expect(existsSync(join(w.worktree("new"), "loose.txt"))).toBe(false);
    // Without the option, a feature starts from the default branch.
    expect(w.state("other").base).toBe("main");
    expect(w.state("other").from).toBeUndefined();
    other.go();
  });

  test("starts at the commit before a running update", async () => {
    const w = world();
    const other = w.own("other", {
      build: [
        { ...done, gate: "g" },
        { ...done, gate: "r" },
      ],
    });
    const feat = w.own("new", { build: [mine] });
    await other.start();
    await other.atGate("g");
    commitToMain(w.project, { "feature.txt": "from main" });
    other.go("g");
    await other.atGate("r");
    const { before } = w.state("other").updating;
    expect(before).not.toBe(head(w, "other"));
    expect(await feat.run(...from("other"))).toStartWith("[new] started");
    expect(w.state("new").baseSha).toBe(before);
    expect(readFileSync(join(w.worktree("new"), "feature.txt"), "utf8")).not.toContain("<<<<<<<");
    other.go("r");
  });

  test("the Reviewer sees only the new work, and status names the other", async () => {
    const w = world();
    const other = w.own("other", { build: [theirs] });
    const feat = w.own("new", { dispatch: ["feature"], build: [commit({ "part.txt": "x" }), mine] });
    await other.start();
    expect(await other.run("status", "other", "--wait")).toStartWith("[other] done");
    // The start asks about the other's pull request, with the new feature's `gh`.
    write(join(w.root, "scenario-new"), { "pr.json": JSON.stringify({ state: "OPEN", headRefOid: head(w, "other") }) });
    expect(await feat.run(...from("other"))).toStartWith("[new] started");
    expect(await feat.run("status", "new", "--wait")).toStartWith("[new] done");
    const diff = readFileSync(join(w.worktree("new"), ".lazyass", "diff.patch"), "utf8");
    expect(diff).toContain("part.txt");
    expect(diff).toContain("mine.txt");
    expect(diff).not.toContain("theirs.txt");
    expect(diff).not.toContain("feature.txt");
    expect(await feat.status()).toContain("\nBuilds on: other\n");
    expect(await other.status()).not.toContain("Builds on");
  });

  test("refuses a feature it can't build on, and leaves nothing behind", async () => {
    const w = world();
    const scenario = join(w.root, "scenario-new");
    const feat = w.own("new");
    const refused = async (other: string, why: string) => {
      const r = await w.cli([...from(other)], { env: { SCENARIO: scenario } });
      expect(r.code).not.toBe(0);
      expect(r.err).toContain("[new] not started: ");
      expect(r.err).toContain(`"${other}"`);
      expect(r.err).toContain(why);
      nothingLeft(w);
    };
    const answer = (state: string) =>
      write(scenario, { "pr.json": JSON.stringify({ state, headRefOid: "0".repeat(40) }) });

    await refused("nobody", "there is no feature");

    const gone = w.own("gone", { build: [{ ...done, gate: "g" }] });
    await gone.start();
    await gone.atGate();
    await gone.run("cancel", "gone");
    await refused("gone", "is cancelled");

    const second = join(w.root, "second");
    sh(w.root, "git", "clone", "-q", w.origin, second);
    sh(second, "git", "config", "user.name", "test");
    sh(second, "git", "config", "user.email", "test@example.invalid");
    const far = w.own("far", { build: [{ ...done, gate: "g" }] });
    await far.run("start", "--name", "far", "--project", second, "add the feature");
    await refused("far", "belongs to another project");
    await far.atGate();
    await far.run("cancel", "far");

    const other = w.own("other");
    await other.start();
    expect(await other.run("status", "other", "--wait")).toStartWith("[other] done");
    answer("MERGED");
    await refused("other", "is already merged");
    answer("CLOSED");
    await refused("other", "is closed");
    sh(w.project, "git", "worktree", "remove", "--force", w.worktree("other"));
    sh(w.project, "git", "branch", "-q", "-D", "lazyass/other");
    answer("OPEN");
    await refused("other", "has no branch");
    answer("MERGED"); // merged and cleaned: it is called merged
    await refused("other", "is already merged");
    expect(feat.calls()).toEqual([]);
  });
});
