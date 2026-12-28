// `lazyass start --from <name>`: a feature that builds on the branch of another one.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { PLAN } from "./fake.ts";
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

const NOTES = "one\ntwo\nthree\nfour\nfive\nsix\nseven\n";
const notes = (text: string) => commit({ "feature.txt": "done", "notes.txt": text });
const ONE = NOTES.replace("one", "ONE");
const URL = "https://github.example/pr/";

/** The other is finished, with pull request 1. The new feature's own one is number 2. */
async function finished(
  build: object = theirs,
  mineBuild: object[] = [mine],
  files?: Record<string, string>,
  agents: object = {},
) {
  const w = world({ files });
  const other = w.own("other", { build: [build] });
  const feat = w.own("new", { ...agents, build: mineBuild });
  await other.start();
  expect(await other.run("status", "other", "--wait")).toStartWith("[other] done");
  const scenario = join(w.root, "scenario-new");
  const otherHead = head(w, "other");
  /** `into`: where it was merged, at the commit that branch has on origin now. */
  const answer = (state: string, into = "main") => {
    const mergeCommit = state === "OPEN" ? null : { oid: sh(w.origin, "git", "rev-parse", into) };
    const pr = { state, headRefOid: otherHead, baseRefName: into, mergeCommit };
    write(scenario, { "pr-1.json": JSON.stringify(pr) });
  };
  answer("OPEN");
  write(scenario, { "gh-number": "2" });
  const gh = (): { args: string[]; body: string }[] =>
    readFileSync(join(scenario, "gh.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  const created = () => gh().findLast((c) => c.args[1] === "create")!;
  const base = () => created().args[created().args.indexOf("--base") + 1];
  const wait = () => feat.run("status", "new", "--wait");
  const origin = (...args: string[]) => sh(w.origin, "git", ...args);
  const pushed = () => origin("branch", "--list", "lazyass/new");
  /** What the pull request shows. */
  const shown = (into = "main") => origin("diff", "--name-only", `${into}...lazyass/new`).split("\n");
  const listed = () => /## What changed\n([\s\S]*?)(\n\n## |$)/.exec(created().body)![1]!;
  return { w, other, feat, scenario, answer, gh, created, base, wait, origin, pushed, shown, listed };
}

/** Starts the new feature, does `meanwhile` while its Builder waits, and lets it finish. */
async function meanwhile(f: Awaited<ReturnType<typeof finished>>, during: () => void) {
  expect(await f.feat.run(...from("other"))).toStartWith("[new] started");
  await f.feat.atGate();
  during();
  f.feat.go();
  return f.wait();
}

const held = { ...mine, gate: "g" };

/** A commit on the other's branch, made and pushed as somebody else would. */
function commitToOther(w: World, files: Record<string, string>) {
  const wt = w.worktree("other");
  write(wt, files);
  sh(wt, "git", "add", "-A", "-f", "--", ...Object.keys(files));
  sh(wt, "git", "commit", "-q", "-m", "more from the other");
  sh(wt, "git", "push", "-q", "origin", "lazyass/other");
}

describe.concurrent("the handover of a feature that builds on another", () => {
  test("targets the other's branch while its pull request is open", async () => {
    const f = await finished();
    expect(await f.feat.run(...from("other"))).toStartWith("[new] started");
    expect(await f.wait()).toStartWith("[new] done");
    expect(f.base()).toBe("lazyass/other");
    expect(f.created().body).toContain(`## Builds on\nThis builds on the feature \`other\`: ${URL}1\n`);
    expect(f.created().body).toContain("has to be merged first");
    expect(f.listed()).toContain("mine.txt");
    expect(f.listed()).not.toContain("theirs.txt");
    expect(f.shown("lazyass/other")).toEqual(["mine.txt"]);
  });

  test("merges in commits of the other that matter, and only those", async () => {
    const first = { ...commit({ "mine.txt": "x", "notes.txt": ONE }), gate: "g" };
    const f = await finished(notes(NOTES), [first]);
    const status = await meanwhile(f, () => commitToOther(f.w, { "notes.txt": NOTES.replace("seven", "SEVEN") }));
    expect(status).toStartWith("[new] done");
    expect(f.origin("log", "--merges", "--format=%s", "lazyass/new")).toBe("Merge lazyass/other into lazyass/new");
    expect(f.base()).toBe("lazyass/other");
    expect(f.created().body).toContain("## Updated from lazyass/other");
    expect(f.shown("lazyass/other")).toEqual(["mine.txt", "notes.txt"]);
    expect(f.listed()).not.toContain("more from the other");
  });

  test("leaves commits of the other that don't matter", async () => {
    const f = await finished(theirs, [held]);
    expect(await meanwhile(f, () => commitToOther(f.w, { "unrelated.txt": "x" }))).toStartWith("[new] done");
    expect(f.origin("log", "--merges", "--format=%s", "lazyass/new")).toBe("");
    expect(f.w.files(f.w.origin, "lazyass/new")).not.toContain("unrelated.txt");
  });

  test("goes to main after a squash merge, with only its own work and no Builder", async () => {
    const own = { ...commit({ "notes.txt": ONE.replace("ONE", "Once"), "mine.txt": "x" }), gate: "g" };
    const f = await finished(notes(ONE), [own], { "notes.txt": NOTES });
    const status = await meanwhile(f, () => {
      commitToMain(f.w.project, { "feature.txt": "done", "notes.txt": ONE }, "squashed");
      f.answer("MERGED");
    });
    expect(status).toStartWith("[new] done");
    expect(f.base()).toBe("main");
    expect(f.feat.calls().map((c) => c.agent)).toEqual(["dispatcher", "builder"]);
    expect(f.shown()).toEqual(["mine.txt", "notes.txt"]);
    expect(f.listed()).toContain("mine.txt");
    expect(f.listed()).not.toContain("feature.txt");
    expect(f.listed()).not.toContain("squashed");
    expect(f.created().body).not.toContain("## Builds on");
  });

  test("goes to main after a real merge, with only its own work", async () => {
    const f = await finished(theirs, [held]);
    const status = await meanwhile(f, () => {
      sh(f.w.project, "git", "merge", "-q", "--no-ff", "-m", "merge the other", "lazyass/other");
      sh(f.w.project, "git", "push", "-q", "origin", "main");
      f.answer("MERGED");
    });
    expect(status).toStartWith("[new] done");
    expect(f.base()).toBe("main");
    expect(f.shown()).toEqual(["mine.txt"]);
    expect(f.listed()).not.toContain("theirs.txt");
  });

  test("fails without an open or merged pull request of the other, until there is one", async () => {
    const f = await finished(theirs, [held]);
    const file = join(f.w.home, "features", "other", "state.json");
    const whole = readFileSync(file, "utf8");
    const { prUrl: _, ...rest } = f.w.state("other");
    // Unfinished, without a pull request.
    write(join(f.w.home, "features", "other"), { "state.json": JSON.stringify({ ...rest, status: "paused" }) });
    const status = await meanwhile(f, () => {});
    expect(status).toStartWith("[new] stuck: Handover failed: ");
    expect(status).toContain('"other", which this builds on, has no pull request yet');
    expect(f.pushed()).toBe("");

    writeFileSync(file, whole);
    f.answer("CLOSED");
    await f.feat.run("resume", "new");
    expect(await f.wait()).toContain('the pull request of "other", which this builds on, is closed');
    expect(f.pushed()).toBe("");

    f.answer("OPEN");
    await f.feat.run("resume", "new");
    expect(await f.wait()).toStartWith("[new] done");
    expect(f.base()).toBe("lazyass/other");
  });

  test("looks again when the other was squash-merged before a resumed handover", async () => {
    const f = await finished();
    write(f.scenario, { "gh-create-fails": "" });
    expect(await f.feat.run(...from("other"))).toStartWith("[new] started");
    expect(await f.wait()).toStartWith("[new] stuck: Handover failed: ");
    commitToMain(f.w.project, { "feature.txt": "done", "theirs.txt": "x" }, "squashed");
    f.answer("MERGED");
    rmSync(join(f.scenario, "gh-create-fails"));
    write(f.scenario, { "gh-recreate": "" });
    await f.feat.run("resume", "new");
    expect(await f.wait()).toStartWith("[new] done");
    expect(f.base()).toBe("main");
    expect(f.shown()).toEqual(["mine.txt"]);
    expect(f.created().body).not.toContain("## Builds on");
  });

  test("stuck work becomes a draft on the other's branch", async () => {
    const f = await finished(theirs, [commit({ "feature.txt": "bad", "mine.txt": "x" }), {}, {}, {}]);
    expect(await f.feat.run(...from("other"))).toStartWith("[new] started");
    expect(await f.wait()).toStartWith("[new] stuck: ");
    expect(f.created().args).toContain("--draft");
    expect(f.base()).toBe("lazyass/other");
    expect(f.created().body).toContain("## Builds on");
  });

  test("stuck work becomes a draft to main once the other is merged", async () => {
    const bad = { ...commit({ "feature.txt": "bad", "mine.txt": "x" }), gate: "g" };
    const f = await finished(theirs, [bad, {}, {}, {}]);
    const status = await meanwhile(f, () => {
      sh(f.w.project, "git", "merge", "-q", "--no-ff", "-m", "merge the other", "lazyass/other");
      sh(f.w.project, "git", "push", "-q", "origin", "main");
      f.answer("MERGED");
    });
    expect(status).toStartWith("[new] stuck: ");
    expect(f.created().args).toContain("--draft");
    expect(f.base()).toBe("main");
    expect(f.created().body).toContain("## Built on a merged feature\n`other` was merged");
  });

  test("pushes nothing if an unpushed commit of the other has a forbidden file", async () => {
    const f = await finished();
    const wt = f.w.worktree("other");
    write(wt, { "secrets/key.txt": "one" });
    sh(wt, "git", "add", "-f", "secrets/key.txt");
    sh(wt, "git", "commit", "-q", "-m", "a key");
    sh(wt, "git", "rm", "-q", "secrets/key.txt");
    sh(wt, "git", "commit", "-q", "-m", "without the key");
    expect(await f.feat.run(...from("other"))).toStartWith("[new] started");
    const status = await f.wait();
    expect(status).toStartWith("[new] stuck: Forbidden files on the branch: ");
    expect(status).toContain("secrets/key.txt");
    expect(f.pushed()).toBe("");
  });
});

describe.concurrent("an update from the other's branch is called by its name", () => {
  const changed = notes(NOTES.replace("one", "Uno"));
  const own = { ...commit({ "notes.txt": ONE, "mine.txt": "x" }), gate: "g" };
  const conflicting = { "notes.txt": NOTES.replace("one", "Uno") };
  /** A Builder that resolves the conflict and breaks the checks, and two more that repair nothing. */
  const unrepaired = [commit({ "notes.txt": ONE, "feature.txt": "bad" }), {}, {}];

  test("in the Builder's job, the Reviewer's heading and the status", async () => {
    const resolve = { ...commit({ "notes.txt": ONE }), gate: "r" };
    const build = [commit({ "mine.txt": "x" }), own, resolve];
    const f = await finished(notes(NOTES), build, { "notes.txt": NOTES }, { dispatch: ["feature"] });
    expect(await f.feat.run(...from("other"))).toStartWith("[new] started");
    await f.feat.atGate();
    commitToOther(f.w, conflicting);
    f.feat.go();
    await f.feat.atGate("r");
    expect(await f.feat.status()).toContain("updating from lazyass/other");
    f.feat.go("r");
    expect(await f.wait()).toStartWith("[new] done");
    const calls = f.feat.calls();
    const builder = calls.findLast((c) => c.agent === "builder").prompt;
    expect(builder).toContain("resolve the conflicts with lazyass/other");
    expect(builder).not.toContain("conflicts with main");
    const reviewer = calls.findLast((c) => c.agent === "reviewer").prompt;
    expect(reviewer).toContain("## lazyass/other was just merged");
    expect(reviewer).not.toContain("## Main was just merged");
  });

  test("in the reason of an update that failed", async () => {
    const f = await finished(notes(NOTES), [own, ...unrepaired], { "notes.txt": NOTES });
    const status = await meanwhile(f, () => commitToOther(f.w, conflicting));
    expect(status).toStartWith("[new] stuck: The update from lazyass/other failed and was undone");
  });

  test("but main once the other is merged, also after the undo put its branch back", async () => {
    const f = await finished(notes(NOTES), [own, ...unrepaired], { "notes.txt": NOTES });
    const status = await meanwhile(f, () => {
      commitToMain(f.w.project, { "feature.txt": "done", ...conflicting }, "squashed");
      f.answer("MERGED");
    });
    expect(status).toStartWith("[new] stuck: The update from main failed and was undone");
    expect(f.w.state("new").base).toBe("lazyass/other");
  });

  test("in the log of why it was updated", async () => {
    const plan = PLAN.replace("## Depends on\nNone", "## Depends on\n- notes.txt");
    const build = [commit({ "mine.txt": "x" }), { ...commit({ "part.txt": "x" }), gate: "g" }];
    const agents = { dispatch: ["feature"], plan: [plan] };
    const f = await finished(changed, build, { "notes.txt": NOTES }, agents);
    const status = await meanwhile(f, () => commitToOther(f.w, { "notes.txt": NOTES }));
    expect(status).toStartWith("[new] done");
    const reasons = f.w.log("new").flatMap((entry) => entry.update ?? []);
    expect(reasons).toEqual(["lazyass/other changed what the plan depends on: notes.txt"]);
  });
});

const newOnly = commit({ "new.txt": "x" });

/**
 * A chain of three: `third` is finished with pull request 1, `other` builds on it and is finished with 2, and the
 * new feature, whose own one is 3, is yet to be started on `other`. Its Builder waits.
 */
async function chain(build: object[] = [{ ...newOnly, gate: "g" }]) {
  const w = world();
  const third = w.own("third", { build: [commit({ "feature.txt": "done", "third.txt": "x" })] });
  const other = w.own("other", { build: [commit({ "other.txt": "x" })] });
  const feat = w.own("new", { build });
  const scenario = (name: string) => join(w.root, `scenario-${name}`);
  const origin = (...args: string[]) => sh(w.origin, "git", ...args);
  /** What `gh`, as `asker` has it, says about the pull request of `name`, number `n`. */
  const answer = (asker: string, n: number, name: string, state: string, into = "main") => {
    const mergeCommit = state === "OPEN" ? null : { oid: origin("rev-parse", into) };
    const pr = { state, headRefOid: head(w, name), baseRefName: into, mergeCommit };
    write(scenario(asker), { [`pr-${n}.json`]: JSON.stringify(pr) });
  };

  await third.start();
  expect(await third.run("status", "third", "--wait")).toStartWith("[third] done");
  write(scenario("other"), { "gh-number": "2" });
  answer("other", 1, "third", "OPEN");
  expect(await other.run("start", "--name", "other", "--from", "third", "add more")).toStartWith("[other] started");
  expect(await other.run("status", "other", "--wait")).toStartWith("[other] done");
  write(scenario("new"), { "gh-number": "3" });
  answer("new", 1, "third", "OPEN");
  answer("new", 2, "other", "OPEN");

  /** Merges `lazyass/<name>` into main on origin, and tells the new feature. */
  const toMain = (n: number, name: string, kind: "real" | "squash" = "real") => {
    if (kind === "real") sh(w.project, "git", "merge", "-q", "--no-ff", "-m", `merge ${name}`, `lazyass/${name}`);
    else {
      sh(w.project, "git", "merge", "-q", "--squash", `lazyass/${name}`);
      sh(w.project, "git", "commit", "-q", "-m", `squashed ${name}`);
    }
    sh(w.project, "git", "push", "-q", "origin", "main");
    answer("new", n, name, "MERGED");
  };
  const otherIntoThird = () => {
    const wt = w.worktree("third");
    sh(wt, "git", "merge", "-q", "--no-ff", "-m", "merge other", "lazyass/other");
    sh(wt, "git", "push", "-q", "origin", "lazyass/third");
    answer("new", 2, "other", "MERGED", "lazyass/third");
  };
  /** `third` goes to main first, so what is merged into its branch afterwards never gets there. */
  const loseOther = () => {
    toMain(1, "third");
    otherIntoThird();
  };

  const gh = (): { args: string[] }[] =>
    existsSync(join(scenario("new"), "gh.jsonl"))
      ? readFileSync(join(scenario("new"), "gh.jsonl"), "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
      : [];
  const created = () => gh().filter((c) => c.args[1] === "create");
  const base = () => {
    const { args } = created().at(-1)!;
    return args[args.indexOf("--base") + 1];
  };
  const start = () => feat.run(...from("other"));
  const wait = () => feat.run("status", "new", "--wait");
  /** Starts the new feature, does `during` while its Builder waits, and lets it finish. */
  const run = async (during: () => void) => {
    expect(await start()).toStartWith("[new] started");
    await feat.atGate();
    during();
    feat.go();
    return wait();
  };
  const pushed = () => origin("branch", "--list", "lazyass/new");
  const shown = (into = "main") => origin("diff", "--name-only", `${into}...lazyass/new`).split("\n");
  return { w, feat, scenario, toMain, otherIntoThird, loseOther, created, base, wait, run, pushed, shown };
}

const LOST = '"other", which this builds on, was merged into lazyass/third, but main lacks its work.';

describe.concurrent("a chain of three features", () => {
  test("stops the handover if main lacks the other's work, until it is there", async () => {
    const f = await chain();
    const status = await f.run(f.loseOther);
    expect(status).toStartWith("[new] stuck: Handover failed: ");
    expect(status).toContain(LOST);
    expect(f.pushed()).toBe("");

    f.toMain(1, "third");
    // The pull request of `third` still says what was merged then.
    await f.feat.run("resume", "new");
    expect(await f.wait()).toStartWith("[new] done");
    expect(f.base()).toBe("main");
    expect(f.shown()).toEqual(["new.txt"]);
  });

  test("lazyass update refuses if main lacks the other's work, and changes nothing", async () => {
    const f = await chain();
    expect(await f.run(() => {})).toStartWith("[new] done");
    write(f.scenario("new"), { "pr.json": JSON.stringify({ state: "OPEN", headRefOid: head(f.w, "new") }) });
    f.loseOther();
    const before = [f.w.state("new"), head(f.w, "new")];
    expect(await f.feat.run("update", "new")).toBe(`[new] ${LOST}`);
    expect([f.w.state("new"), head(f.w, "new")]).toEqual(before);
  });

  test("makes no draft of stuck work if main lacks the other's work", async () => {
    const bad = { ...commit({ "feature.txt": "bad", "new.txt": "x" }), gate: "g" };
    const f = await chain([bad, {}, {}, {}]);
    const status = await f.run(f.loseOther);
    expect(status).toStartWith("[new] stuck: ");
    expect(status).toContain(LOST);
    expect(f.created()).toEqual([]);
    expect(f.pushed()).toBe("");
  });

  test("goes to the third's branch while its pull request is open", async () => {
    const f = await chain();
    expect(await f.run(f.otherIntoThird)).toStartWith("[new] done");
    expect(f.base()).toBe("lazyass/third");
    expect(f.shown("lazyass/third")).toEqual(["new.txt"]);
  });

  test.each(["real", "squash"] as const)("goes to main once the third is merged too: %s merge", async (kind) => {
    const f = await chain();
    const status = await f.run(() => {
      f.otherIntoThird();
      f.toMain(1, "third", kind);
    });
    expect(status).toStartWith("[new] done");
    expect(f.base()).toBe("main");
    expect(f.shown()).toEqual(["new.txt"]);
    expect(f.w.files(f.w.origin, "lazyass/new")).toEqual(expect.arrayContaining(["third.txt", "other.txt"]));
  });

  test("goes to main after both were squash-merged into it, one by one", async () => {
    const f = await chain();
    const status = await f.run(() => {
      f.toMain(1, "third", "squash");
      f.toMain(2, "other", "squash");
    });
    expect(status).toStartWith("[new] done");
    expect(f.base()).toBe("main");
    expect(f.shown()).toEqual(["new.txt"]);
  });
});

/** The new feature is finished too, and `gh` says its pull request is open. */
async function handedOver(build: object = theirs, mineBuild: object[] = [mine], files?: Record<string, string>) {
  const f = await finished(build, mineBuild, files);
  expect(await f.feat.run(...from("other"))).toStartWith("[new] started");
  expect(await f.wait()).toStartWith("[new] done");
  write(f.scenario, { "pr.json": JSON.stringify({ state: "OPEN", headRefOid: head(f.w, "new") }) });
  const lazyassUpdate = () => f.feat.run("update", "new");
  const edits = () => f.gh().filter((c) => c.args[1] === "edit");
  const edited = () => edits().at(-1)!;
  const editedBase = () => edited().args[edited().args.indexOf("--base") + 1];
  const merges = () => f.origin("log", "--merges", "--format=%s", "lazyass/new");
  return { ...f, lazyassUpdate, edits, edited, editedBase, merges };
}

describe.concurrent("lazyass update of a feature that builds on another", () => {
  test("merges in what matters from the other's branch, and keeps the base", async () => {
    const f = await handedOver(notes(NOTES), [commit({ "mine.txt": "x", "notes.txt": ONE })]);
    commitToOther(f.w, { "notes.txt": NOTES.replace("seven", "SEVEN") });
    expect(await f.lazyassUpdate()).toBe("[new] updating from lazyass/other.");
    expect(await f.wait()).toStartWith("[new] done");
    expect(f.merges()).toBe("Merge lazyass/other into lazyass/new");
    expect(f.editedBase()).toBe("lazyass/other");
    expect(f.shown("lazyass/other")).toEqual(["mine.txt", "notes.txt"]);
  });

  test("only moves the pull request to main after a real merge", async () => {
    const f = await handedOver();
    sh(f.w.project, "git", "merge", "-q", "--no-ff", "-m", "merge the other", "lazyass/other");
    sh(f.w.project, "git", "push", "-q", "origin", "main");
    f.answer("MERGED");
    const before = head(f.w, "new");
    expect(await f.lazyassUpdate()).toBe("[new] updating from main.");
    expect(await f.wait()).toStartWith("[new] done");
    expect(head(f.w, "new")).toBe(before);
    expect(f.editedBase()).toBe("main");
    expect(f.edited().body).not.toContain("## Builds on");
    expect(f.w.state("new").base).toBe("main");
    expect(f.shown()).toEqual(["mine.txt"]);
  });

  // A real merge only moves the pull request, after a squash merge the branch is updated too.
  test.each(["real", "squash"])("tries again on resume if the pull request can't be moved: %s merge", async (kind) => {
    const f = await handedOver();
    if (kind === "squash") commitToMain(f.w.project, { "feature.txt": "done", "theirs.txt": "x" }, "squashed");
    else {
      sh(f.w.project, "git", "merge", "-q", "--no-ff", "-m", "merge the other", "lazyass/other");
      sh(f.w.project, "git", "push", "-q", "origin", "main");
    }
    f.answer("MERGED");
    write(f.scenario, { "gh-edit-fails": "" });
    expect(await f.lazyassUpdate()).toBe("[new] updating from main.");
    const status = await f.wait();
    expect(status).toStartWith("[new] stuck: Handover failed: gh pr edit failed: gh: can't change the base");
    expect(status).toContain("lazyass resume new");
    expect(await f.lazyassUpdate()).toContain("its handover failed");

    rmSync(join(f.scenario, "gh-edit-fails"));
    await f.feat.run("resume", "new");
    expect(await f.wait()).toStartWith("[new] done");
    expect(f.edits()).toHaveLength(2);
    expect(f.editedBase()).toBe("main");
    expect(f.edited().body).not.toContain("## Builds on");
    expect(f.shown()).toEqual(["mine.txt"]);
  });

  test("goes to main after a squash merge, and keeps only its own work when main moves on", async () => {
    const f = await handedOver(notes(ONE), [commit({ "notes.txt": ONE.replace("ONE", "Once"), "mine.txt": "x" })], {
      "notes.txt": NOTES,
    });
    commitToMain(f.w.project, { "feature.txt": "done", "notes.txt": ONE }, "squashed");
    f.answer("MERGED");
    const own = () => /## What changed\n([\s\S]*?)(\n\n## |$)/.exec(f.edited().body)![1]!;
    const onlyOwn = () => {
      expect(f.editedBase()).toBe("main");
      expect(f.shown()).toEqual(["mine.txt", "notes.txt"]);
      expect(own()).toContain("mine.txt");
      expect(own()).not.toContain("feature.txt");
      expect(own()).not.toContain("squashed");
    };
    expect(await f.lazyassUpdate()).toBe("[new] updating from main.");
    expect(await f.wait()).toStartWith("[new] done");
    onlyOwn();

    commitToMain(f.w.project, { "notes.txt": ONE.replace("seven", "SEVEN") }, "moved on");
    expect(await f.lazyassUpdate()).toBe("[new] updating from main.");
    expect(await f.wait()).toStartWith("[new] done");
    expect(f.edits()).toHaveLength(2);
    onlyOwn();
    expect(own()).not.toContain("moved on");
  });

  test("is refused if nothing moved, or the other's pull request is closed", async () => {
    const f = await handedOver();
    const before = [f.w.state("new"), head(f.w, "new")];
    expect(await f.lazyassUpdate()).toBe("[new] lazyass/other has not moved.");
    f.answer("CLOSED");
    expect(await f.lazyassUpdate()).toBe('[new] the pull request of "other", which this builds on, is closed.');
    expect([f.w.state("new"), head(f.w, "new")]).toEqual(before);
  });
});
