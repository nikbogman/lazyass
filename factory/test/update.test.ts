// A run brings its work up to date with main before the pull request, when main moved in a way that matters.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { PLAN, REPORT } from "./fake.ts";
import { cleanup, commitToMain, CONFIG, sh, until, world, write } from "./helpers.ts";

setDefaultTimeout(180_000);
afterAll(cleanup);

type World = ReturnType<typeof world>;

const commit = (files: Record<string, string>) => ({ write: files, commit: true });
const done = commit({ "feature.txt": "done" });
/** A Builder that waits for the test, so that main can move under the run. */
const held = (files: Record<string, string> = { "feature.txt": "done" }) => ({ ...commit(files), gate: "g" });
const NOTES = "one\ntwo\nthree\nfour\nfive\nsix\nseven\n";
/** Changed by the feature at the top and by main at the bottom: the same file, without a conflict. */
const ours = NOTES.replace("one", "ONE");
const theirs = NOTES.replace("seven", "SEVEN");
const withNotes = { files: { "notes.txt": NOTES } };
const dependsOn = (path: string) => PLAN.replace("## Depends on\nNone", `## Depends on\n- ${path}`);

const out = async (w: World, ...args: string[]) => (await w.cli(args)).out;
const wait = (w: World) => out(w, "status", "feat", "--wait");
const start = (w: World) => w.cli(["start", "--name", "feat", "add the feature"]);
const agents = (w: World) => w.calls().map((c) => c.agent);
const of = (w: World, agent: string) => w.calls().filter((c) => c.agent === agent);
const body = (w: World) => w.gh().find((c) => c.args[1] === "create")!.body as string;
const mainSha = (w: World) => sh(w.origin, "git", "rev-parse", "main");
const onBranch = (w: World, ...args: string[]) => sh(w.origin, "git", ...args, "lazyass/feat");
const merges = (w: World) => onBranch(w, "log", "--merges", "--format=%s").split("\n").filter(Boolean);
const show = (w: World, path: string) => sh(w.origin, "git", "show", `lazyass/feat:${path}`);
/** No commit that was pushed has a conflict marker in it. */
const noMarkers = (w: World) => expect(onBranch(w, "log", "-p", "--diff-merges=separate")).not.toContain("<<<<<<<");

/** Starts, moves main while the first gated Builder waits, and lets it go. */
async function moveMain(w: World, files: Record<string, string>) {
  await start(w);
  await w.atGate("g");
  commitToMain(w.project, files);
  w.go("g");
}

describe.concurrent("no update", () => {
  test("main did not move", async () => {
    const w = world();
    expect(await w.feature()).toStartWith("[feat] done");
    expect(merges(w)).toEqual([]);
    expect(body(w)).not.toContain("## Updated from");
  });

  test("main moved, but nothing in it matters", async () => {
    const w = world({ scenario: { build: [held()] } });
    await moveMain(w, { "other.txt": "new" });
    expect(await wait(w)).toStartWith("[feat] done");
    expect(merges(w)).toEqual([]);
    expect(w.files(w.origin, "lazyass/feat")).not.toContain("other.txt");
    expect(body(w)).not.toContain("## Updated from");
  });
});

describe.concurrent("a clean update", () => {
  test("both sides changed a file: setup and checks run again, and no agent", async () => {
    const config = { ...CONFIG, setup: ["bun --version"] };
    const first = held({ "feature.txt": "done", "notes.txt": ours });
    const w = world({ config, ...withNotes, scenario: { build: [first] } });
    await moveMain(w, { "notes.txt": theirs });
    expect(await wait(w)).toStartWith("[feat] done");
    expect(merges(w)).toEqual(["Merge main into lazyass/feat"]);
    expect(show(w, "notes.txt")).toBe(ours.replace("seven", "SEVEN").trim());
    expect(agents(w)).toEqual(["dispatcher", "builder"]);
    const log = w.log();
    const after = log.slice(log.findIndex((e) => e.update));
    expect(after.flatMap((e) => (e.command ? [[e.command, e.code]] : []))).toEqual([
      ["bun --version", 0],
      ["bun check.ts", 0],
    ]);
    expect(body(w)).toContain("## Updated from main");
    expect(body(w)).toContain(mainSha(w).slice(0, 7));
    expect(body(w)).toContain("No Builder had to change anything");
    expect(body(w)).not.toContain("move main");
    expect(w.state()).toMatchObject({ baseSha: mainSha(w), updated: { builder: false } });
    expect(w.state().updating).toBeUndefined();
  });

  test("main changed what the plan depends on", async () => {
    const task1 = done;
    const task2 = held({ "part.txt": "x" });
    const w = world({ scenario: { dispatch: ["feature"], plan: [dependsOn("lib.txt")], build: [task1, task2] } });
    await moveMain(w, { "lib.txt": "changed" });
    expect(await wait(w)).toStartWith("[feat] done");
    expect(merges(w)).toHaveLength(1);
    expect(agents(w)).toEqual(["dispatcher", "planner", "builder", "builder", "reviewer"]);
    expect(show(w, "lib.txt")).toBe("changed");
  });

  test("failing checks go to a Builder, and its repair is reviewed", async () => {
    const scenario = {
      dispatch: ["feature"],
      plan: [dependsOn("check.ts")],
      build: [done, held({ "part.txt": "x" }), commit({ "fixed.txt": "x" })],
    };
    const w = world({ scenario });
    await moveMain(w, { "check.ts": NEEDS_FIXED });
    expect(await wait(w)).toStartWith("[feat] done");
    // The recipe's own review, then the repair and its review.
    expect(agents(w).slice(4)).toEqual(["reviewer", "builder", "reviewer"]);
    const [, , repair] = of(w, "builder");
    expect(repair!.prompt).toContain("repair the code after the merge");
    expect(repair!.prompt).toContain("needs fixed.txt");
    expect(repair!.level).toBe("strong");
    const [first, second] = of(w, "reviewer");
    expect(first!.prompt).not.toContain("## Main was just merged");
    expect(second!.prompt).toContain("## Main was just merged");
    expect(body(w)).toContain("was reviewed again");
  });

  test("a quick change gets only the checks", async () => {
    const scenario = { build: [held(), commit({ "fixed.txt": "x" })] };
    const w = world({ scenario, files: { "notes.txt": NOTES } });
    await moveMain(w, { "feature.txt": "done", "check.ts": NEEDS_FIXED });
    expect(await wait(w)).toStartWith("[feat] done");
    expect(agents(w)).toEqual(["dispatcher", "builder", "builder"]);
    expect(body(w)).toContain("Quick changes are not reviewed");
  });

  test("the app report is kept, with a note", async () => {
    const scenario = {
      dispatch: ["feature"],
      plan: [dependsOn("lib.txt").replace("## Task 1", "## Visible\nyes: the list\n\n## Task 1")],
      build: [done, commit({ "part.txt": "x" })],
      verify: [{ gate: "g", text: REPORT }],
    };
    const config = { ...CONFIG, verify: { map: ".lazyass/map", start: "bun scripts/verify.ts" } };
    const files = { "scripts/verify.ts": APP, ".lazyass/map/README.md": "The list.\n" };
    const w = world({ scenario, config, files });
    await moveMain(w, { "lib.txt": "changed" });
    expect(await wait(w)).toStartWith("[feat] done");
    expect(of(w, "verifier")).toHaveLength(1);
    expect(body(w)).toContain("## Checked in the app");
    expect(body(w)).toContain("The app was checked before the update.");
  });
});

describe.concurrent("a conflict", () => {
  test("a Builder resolves it and the result is reviewed; only the feature's own work counts", async () => {
    const scenario = { dispatch: ["feature"], build: [done, held({ "part.txt": "x" }), done] };
    const w = world({ scenario });
    await moveMain(w, { "feature.txt": "from main", "other.txt": "new", "secrets/key.txt": "main's own" });
    expect(await wait(w)).toStartWith("[feat] done");
    expect(agents(w).slice(4)).toEqual(["reviewer", "builder", "reviewer"]);
    const resolve = of(w, "builder")[2]!;
    expect(resolve.level).toBe("strong");
    expect(resolve.prompt).toContain("### Conflicted files\nfeature.txt");
    expect(resolve.prompt).toContain("CONFLICT");
    const [, review] = of(w, "reviewer");
    expect(review!.prompt).toContain("These files conflicted:\nfeature.txt");
    const diff = readFileSync(join(w.worktree(), ".lazyass", "diff.patch"), "utf8");
    expect(diff).toContain("feature.txt");
    expect(diff).not.toContain("other.txt");
    expect(merges(w)).toHaveLength(1);
    expect(show(w, "feature.txt")).toBe("done");
    noMarkers(w);
    expect(body(w)).not.toContain("move main");
    expect(body(w)).toContain("was reviewed again");
  });

  test("markers left in a document are sent back", async () => {
    const scenario = {
      build: [held({ "feature.txt": "done", "doc.md": "ours\n" }), {}, commit({ "doc.md": "both\n" })],
    };
    const w = world({ scenario, files: { "doc.md": "base\n" } });
    await moveMain(w, { "doc.md": "theirs\n" });
    expect(await wait(w)).toStartWith("[feat] done");
    expect(of(w, "builder")[2]!.prompt).toContain("Conflict markers are left in: doc.md");
    expect(agents(w)).toEqual(["dispatcher", "builder", "builder", "builder"]);
    expect(show(w, "doc.md")).toBe("both");
    expect(merges(w)).toHaveLength(1);
    noMarkers(w);
  });
});

describe.concurrent("a failed update", () => {
  test("is undone, and a draft is opened from the commit before", async () => {
    // The merged check fails, and the Builders can't repair it.
    const note = { write: { ".lazyass/progress.md": "- from the update\n" } };
    const attempt = { steps: [commit({ "tried.txt": "x" }), note] };
    const first = held({ "feature.txt": "done", "notes.txt": ours });
    const w = world({ ...withNotes, scenario: { build: [first, attempt, {}, {}] } });
    await start(w);
    await w.atGate("g");
    const base = w.state().baseSha;
    commitToMain(w.project, { "notes.txt": theirs, "check.ts": NEEDS_FIXED });
    w.go("g");
    expect(await wait(w)).toStartWith("[feat] stuck: The update from main failed and was undone: Checks still fail");
    const state = w.state();
    expect(state).toMatchObject({ updateFailed: true, baseSha: base, green: true, base: "main" });
    expect(state.updating).toBeUndefined();
    expect(state.reason).toContain("lazyass update feat");
    expect(merges(w)).toEqual([]);
    expect(show(w, "feature.txt")).toBe("done");
    expect(sh(w.worktree(), "git", "rev-parse", "HEAD")).toBe(onBranch(w, "rev-parse"));
    const create = w.gh().find((c) => c.args[1] === "create")!;
    expect(create.args).toContain("--draft");
    expect(create.body).toContain("The update from main failed");
    expect(create.body).not.toContain("## Updated from");
    expect(create.body).not.toContain("needs fixed.txt");
    expect(create.body).not.toContain("from the update");
    expect(w.files(w.origin, "lazyass/feat")).not.toContain("tried.txt");
  });

  test("a Builder that changes an off-limits file gets nothing pushed", async () => {
    const scenario = { build: [held(), commit({ "feature.txt": "done", "secrets/mine.txt": "x" })] };
    const w = world({ scenario });
    await moveMain(w, { "feature.txt": "from main" });
    const status = await wait(w);
    expect(status).toContain("forbidden files: secrets/mine.txt");
    expect(w.files(w.origin, "lazyass/feat")).not.toContain("secrets/mine.txt");
    expect(merges(w)).toEqual([]);
    expect(show(w, "feature.txt")).toBe("done");
  });
});

describe.concurrent("an interrupted update", () => {
  const reviewed = { dispatch: ["feature"] };
  const both = { "feature.txt": "from main", "other.txt": "new" };
  const finished = (w: World) => {
    expect(show(w, "other.txt")).toBe("new");
    expect(show(w, "feature.txt")).toBe("done");
    expect(merges(w)).toHaveLength(1);
    noMarkers(w);
  };

  test("paused while a Builder resolves", async () => {
    const scenario = { ...reviewed, build: [done, held({ "part.txt": "x" }), { ...done, gate: "r" }] };
    const w = world({ scenario });
    await moveMain(w, both);
    await w.atGate("r");
    await out(w, "pause", "feat");
    w.go("r");
    expect(await wait(w)).toStartWith("[feat] paused by you, at: updating from main");
    expect(await out(w, "resume", "feat")).toBe("[feat] resumed.");
    expect(await wait(w)).toStartWith("[feat] done");
    finished(w);
    // The recipe's own review, and one of the resolved conflict.
    expect(of(w, "reviewer")).toHaveLength(2);
  });

  test("cancelled while paused in an update: the branch has no half-made merge", async () => {
    const w = world({ scenario: { ...reviewed, build: [done, held({ "part.txt": "x" }), { ...done, gate: "r" }] } });
    await moveMain(w, both);
    await w.atGate("r");
    await out(w, "pause", "feat");
    w.go("r");
    expect(await wait(w)).toStartWith("[feat] paused by you, at: updating from main");
    expect(await out(w, "cancel", "feat")).toStartWith("[feat] cancelled.");
    const branch = (...args: string[]) => sh(w.project, "git", ...args, "lazyass/feat");
    expect(branch("log", "--merges", "--format=%s")).toBe("");
    expect(branch("log", "-p", "--diff-merges=separate")).not.toContain("<<<<<<<");
  });

  test("killed while a Builder resolves", async () => {
    const half = { write: { "feature.txt": "half" }, hang: true };
    const w = world({ scenario: { build: [held(), half] } });
    await moveMain(w, both);
    await until(() => existsSync(join(w.scenario, "child.pid")), 150_000);
    await out(w, "pause", "feat", "--now");
    expect(await out(w, "resume", "feat")).toBe("[feat] resumed.");
    expect(await wait(w)).toStartWith("[feat] done");
    finished(w);
  });

  test("killed during the checks of a clean merge", async () => {
    const slow = `import { existsSync, writeFileSync } from "node:fs";
const dir = process.env.SCENARIO;
if (existsSync(dir + "/slow")) {
  writeFileSync(dir + "/at-check", "");
  await Bun.sleep(600_000);
}
`;
    const w = world({ ...withNotes, scenario: { build: [held({ "feature.txt": "done", "notes.txt": ours })] } });
    await start(w);
    await w.atGate("g");
    commitToMain(w.project, { "notes.txt": theirs, "check.ts": slow });
    write(w.scenario, { slow: "" });
    w.go("g");
    await w.atGate("check");
    await out(w, "pause", "feat", "--now");
    rmSync(join(w.scenario, "slow"));
    await out(w, "resume", "feat");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(merges(w)).toHaveLength(1);
    expect(show(w, "notes.txt")).toBe(ours.replace("seven", "SEVEN").trim());
    expect(agents(w)).toEqual(["dispatcher", "builder"]);
  });

  /** Kills the run in the review after the merge, and leaves the branch as an undo that was killed halfway does. */
  async function killInUndo(w: World) {
    await until(() => existsSync(join(w.scenario, "child.pid")), 150_000);
    await out(w, "pause", "feat", "--now");
    expect(w.state()).toMatchObject({ green: true, updating: { reviewing: true } });
    sh(w.worktree(), "git", "reset", "-q", "--hard", w.state().updating.before);
    expect(await out(w, "resume", "feat")).toBe("[feat] resumed.");
    expect(await wait(w)).toStartWith("[feat] done");
  }
  const review = ["No findings\n", { hang: true }];

  test("killed while it is undone: a lost repair is made again", async () => {
    const fix = commit({ "fixed.txt": "x" });
    const build = [done, held({ "part.txt": "x" }), fix, fix];
    const w = world({ scenario: { ...reviewed, plan: [dependsOn("check.ts")], build, review } });
    await moveMain(w, { "check.ts": NEEDS_FIXED });
    await killInUndo(w);
    expect(agents(w).slice(4)).toEqual(["reviewer", "builder", "reviewer", "builder", "reviewer"]);
    expect(of(w, "builder")[3]!.prompt).toContain("needs fixed.txt");
    expect(show(w, "fixed.txt")).toBe("x");
    expect(body(w)).toContain("was reviewed again");
    expect(merges(w)).toHaveLength(1);
  });

  test("killed while it is undone: a resolved conflict is kept, and reviewed again", async () => {
    const w = world({ scenario: { ...reviewed, build: [done, held({ "part.txt": "x" }), done], review } });
    await moveMain(w, both);
    await killInUndo(w);
    expect(agents(w).slice(4)).toEqual(["reviewer", "builder", "reviewer", "reviewer"]);
    finished(w);
  });

  test("a change of direction waits for its end, and is then built on the updated work", async () => {
    const plan2 = `${PLAN}\n## Task 3: The new way\nDo it.\n`;
    const scenario = {
      ...reviewed,
      plan: [PLAN, { gate: "p", text: plan2 }],
      build: [done, held({ "part.txt": "x" }), { ...done, gate: "r" }, commit({ "new.txt": "x" })],
    };
    const w = world({ scenario });
    await start(w);
    await w.atGate("g");
    const base = w.state().baseSha;
    commitToMain(w.project, both);
    w.go("g");
    await w.atGate("r");
    await out(w, "steer", "feat", "do it another way");
    w.go("r");
    await w.atGate("p");
    expect(w.state().updating).toBeUndefined();
    expect(w.state().baseSha).not.toBe(base);
    expect(sh(w.worktree(), "git", "log", "--merges", "--format=%s", `${base}..HEAD`)).not.toBe("");
    w.go("p");
    expect(await wait(w)).toStartWith("[feat] done");
    finished(w);
    expect(show(w, "new.txt")).toBe("x");
  });

  test("a fetch that fails, then resume", async () => {
    const w = world({ scenario: { build: [held(), done] } });
    await start(w);
    await w.atGate("g");
    commitToMain(w.project, both);
    renameSync(w.origin, `${w.origin}-away`);
    w.go("g");
    const status = await wait(w);
    expect(status).toStartWith("[feat] stuck: Handover failed: ");
    expect(status).toContain("lazyass resume feat");
    expect(w.state().phase).toBe("update");
    renameSync(`${w.origin}-away`, w.origin);
    expect(await out(w, "resume", "feat")).toBe("[feat] resumed.");
    expect(await wait(w)).toStartWith("[feat] done");
    finished(w);
  });
});

/** What GitHub says about the pull request. */
const pr = (w: World, state: string) =>
  write(w.scenario, { "pr.json": JSON.stringify({ state, headRefOid: onBranch(w, "rev-parse") }) });
const update = (w: World) => out(w, "update", "feat");
const stateText = (w: World) => readFileSync(join(w.home, "features", "feat", "state.json"), "utf8");
const edits = (w: World) => w.gh().filter((c) => c.args[1] === "edit");
const readied = (w: World) => w.gh().filter((c) => c.args[1] === "ready");
const isAncestor = (w: World, commit: string) =>
  sh(w.origin, "git", "merge-base", "--is-ancestor", commit, "lazyass/feat");
const cleaned = async (w: World) => {
  pr(w, "MERGED");
  expect(await out(w, "clean")).toStartWith("[feat] cleaned: the pull request is merged.");
  expect(existsSync(w.worktree())).toBe(false);
};

/** A feature that changed `notes.txt` and is finished, its pull request open. */
async function finishedWithNotes(more: object[] = [], files: Record<string, string> = {}) {
  const first = commit({ "feature.txt": "done", "notes.txt": ours });
  const w = world({ files: { "notes.txt": NOTES, ...files }, scenario: { build: [first, ...more] } });
  expect(await w.feature()).toStartWith("[feat] done");
  pr(w, "OPEN");
  return w;
}

describe.concurrent("lazyass update", () => {
  test("updates a finished feature, again and again, and clean removes it", async () => {
    const w = await finishedWithNotes();
    for (const [i, text] of [theirs, NOTES.replace("seven", "7")].entries()) {
      const old = onBranch(w, "rev-parse");
      commitToMain(w.project, { "notes.txt": text });
      pr(w, "OPEN");
      expect(await update(w)).toBe("[feat] updating from main.");
      expect(await wait(w)).toStartWith("[feat] done");
      isAncestor(w, old);
      isAncestor(w, mainSha(w));
      expect(merges(w)).toHaveLength(i + 1);
      expect(edits(w)).toHaveLength(i + 1);
      expect(edits(w)[i]!.body).toContain("## Updated from main");
      expect(edits(w)[i]!.body).toContain(mainSha(w).slice(0, 7));
      expect(edits(w)[i]!.body).not.toContain("move main");
    }
    expect(agents(w)).toEqual(["dispatcher", "builder"]);
    await cleaned(w);
  });

  test("a conflict gets a Builder and a review", async () => {
    const w = world({ scenario: { dispatch: ["feature"], build: [done, commit({ "part.txt": "x" }), done] } });
    expect(await w.feature()).toStartWith("[feat] done");
    commitToMain(w.project, { "feature.txt": "from main" });
    pr(w, "OPEN");
    await update(w);
    expect(await wait(w)).toStartWith("[feat] done");
    expect(agents(w).slice(4)).toEqual(["reviewer", "builder", "reviewer"]);
    expect(show(w, "feature.txt")).toBe("done");
    noMarkers(w);
  });

  test("a feature of the first version, saved without a recipe, counts as quick", async () => {
    const w = world({ scenario: { build: [done, done] } });
    expect(await w.feature()).toStartWith("[feat] done");
    const { recipe, why, reviews, task, fixed, ...first } = JSON.parse(stateText(w));
    expect({ recipe, why, reviews, task, fixed }).toMatchObject({ recipe: "quick", reviews: [] });
    writeFileSync(join(w.home, "features", "feat", "state.json"), JSON.stringify(first));
    commitToMain(w.project, { "feature.txt": "from main" });
    pr(w, "OPEN");
    await update(w);
    expect(await wait(w)).toStartWith("[feat] done");
    expect(agents(w)).toEqual(["dispatcher", "builder", "builder"]);
    expect(show(w, "feature.txt")).toBe("done");
    expect(edits(w)[0]!.body).toContain("Quick changes are not reviewed");
  });

  test("waits in the queue when all places are taken", async () => {
    const w = await finishedWithNotes();
    commitToMain(w.project, { "notes.txt": theirs });
    const others = ["a", "b", "c"].map((name) => w.own(name, { build: [{ ...done, gate: "g" }] }));
    for (const other of others) await other.start();
    for (const other of others) await other.atGate();
    expect(await update(w)).toStartWith("[feat] queued: ");
    for (const other of others) other.go();
    expect(await wait(w)).toStartWith("[feat] done");
    expect(merges(w)).toHaveLength(1);
  });

  test("says why it does nothing, and changes nothing", async () => {
    const w = await finishedWithNotes();
    const remote = () => onBranch(w, "rev-parse");
    const refuses = async (why: string) => {
      const before = [stateText(w), remote()];
      const r = await w.cli(["update", "feat"]);
      expect(r).toMatchObject({ code: 0, out: `[feat] ${why}` });
      expect([stateText(w), remote()]).toEqual(before);
    };
    await refuses("main has not moved.");
    commitToMain(w.project, { "other.txt": "new" });
    await refuses("nothing in it matters to this feature.");
    commitToMain(w.project, { "notes.txt": theirs });
    pr(w, "MERGED");
    await refuses("its pull request is merged.");
    pr(w, "CLOSED");
    await refuses("its pull request is closed.");
    pr(w, "OPEN");

    const file = join(w.home, "features", "feat", "state.json");
    const finished = stateText(w);
    const asState = async (patch: object, why: string) => {
      writeFileSync(file, JSON.stringify({ ...JSON.parse(finished), ...patch }));
      await refuses(why);
      writeFileSync(file, finished);
    };
    const looks = "a run looks at main itself before its pull request.";
    await asState({ status: "running" }, `is running: ${looks}`);
    // Just starting, so it has not lost its process.
    await asState({ status: "queued", queuedAt: 1, pid: undefined, spawnedAt: Date.now() }, `is queued: ${looks}`);
    await asState({ status: "paused" }, `is paused: ${looks}`);
    await asState({ status: "waiting", question: "why?" }, `is waiting: ${looks}`);
    await asState({ status: "cancelled" }, "is cancelled: only a finished feature can be updated.");
    const stuck = { status: "stuck", reason: "Checks still fail", blocked: "Checks still fail" };
    await asState(stuck, "is stuck: only a finished feature can be updated.");
    await asState(
      { status: "stuck", reason: "Handover failed: no network" },
      "its handover failed. Fix the problem, then: lazyass resume feat",
    );

    const git = join(w.worktree(), ".git");
    renameSync(git, `${git}-away`);
    await refuses("its worktree is gone.");
    renameSync(`${git}-away`, git);

    const wt = realpathSync.native(w.worktree());
    write(w.worktree(), { "mine.txt": "my notes" });
    expect(await update(w)).toContain("uncommitted files in ");
    expect(await update(w)).toContain("mine.txt");
    rmSync(join(wt, "mine.txt"));
    sh(wt, "git", "checkout", "-q", "--detach");
    expect(await update(w)).toContain("its worktree does not have lazyass/feat checked out");
    sh(wt, "git", "checkout", "-q", "lazyass/feat");

    const head = remote();
    const id = ["-c", "user.name=other", "-c", "user.email=other@example.invalid"];
    const added = sh(w.origin, "git", ...id, "commit-tree", `${head}^{tree}`, "-p", head, "-m", "elsewhere");
    sh(w.origin, "git", "update-ref", "refs/heads/lazyass/feat", added);
    await refuses("lazyass/feat on GitHub has commits that the local branch lacks.");
    expect(edits(w)).toEqual([]);
  });

  test("a failed update leaves the pull request alone, and a second one works", async () => {
    const w = await finishedWithNotes([{}, {}, {}, commit({ "fixed.txt": "x" })]);
    const old = onBranch(w, "rev-parse");
    commitToMain(w.project, { "notes.txt": theirs, "check.ts": NEEDS_FIXED });
    await update(w);
    expect(await wait(w)).toStartWith("[feat] stuck: The update from main failed and was undone: Checks still fail");
    expect(onBranch(w, "rev-parse")).toBe(old);
    expect(sh(w.worktree(), "git", "rev-parse", "HEAD")).toBe(old);
    expect(w.gh().filter((c) => c.args[1] === "create")).toHaveLength(1);
    expect(edits(w)).toEqual([]);
    expect(w.state()).toMatchObject({ updateFailed: true });

    expect(await update(w)).toBe("[feat] updating from main.");
    expect(await wait(w)).toStartWith("[feat] done");
    isAncestor(w, old);
    expect(edits(w)).toHaveLength(1);
    expect(w.state().updateFailed).toBeUndefined();
    expect(w.state().blocked).toBeUndefined();
  });

  test("clean removes a feature whose update failed", async () => {
    const w = await finishedWithNotes([{}, {}, {}]);
    commitToMain(w.project, { "notes.txt": theirs, "check.ts": NEEDS_FIXED });
    await update(w);
    expect(await wait(w)).toStartWith("[feat] stuck: ");
    await cleaned(w);
  });

  test("takes the draft of a run whose own update failed out of draft", async () => {
    const first = held({ "feature.txt": "done", "notes.txt": ours });
    const w = world({ ...withNotes, scenario: { build: [first, {}, {}, {}, commit({ "fixed.txt": "x" })] } });
    await moveMain(w, { "notes.txt": theirs, "check.ts": NEEDS_FIXED });
    expect(await wait(w)).toStartWith("[feat] stuck: The update from main failed");
    pr(w, "OPEN");
    expect(await update(w)).toBe("[feat] updating from main.");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(merges(w)).toHaveLength(1);
    expect(readied(w)).toHaveLength(1);
    expect(edits(w)[0]!.body).not.toContain("## Stuck");
  });

  test("nothing is pushed when the pull request is merged while a Builder resolves", async () => {
    const w = world({ scenario: { build: [done, { ...done, gate: "r" }] } });
    expect(await w.feature()).toStartWith("[feat] done");
    const old = onBranch(w, "rev-parse");
    commitToMain(w.project, { "feature.txt": "from main" });
    pr(w, "OPEN");
    await update(w);
    await w.atGate("r");
    pr(w, "MERGED");
    w.go("r");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(onBranch(w, "rev-parse")).toBe(old);
    expect(sh(w.worktree(), "git", "rev-parse", "HEAD")).toBe(old);
    expect(edits(w)).toEqual([]);
    expect(w.state().updating).toBeUndefined();
  });

  test("a merge commit that changes an off-limits file gets nothing pushed", async () => {
    const w = await finishedWithNotes([], { "secrets/key.txt": "one" });
    const old = onBranch(w, "rev-parse");
    commitToMain(w.project, { "older.txt": "x" });
    const wt = w.worktree();
    sh(wt, "git", "merge", "--no-commit", "origin/main");
    write(wt, { "secrets/key.txt": "altered" });
    sh(wt, "git", "add", "-f", "secrets/key.txt");
    sh(wt, "git", "commit", "-q", "-m", "merge an older main");
    commitToMain(w.project, { "notes.txt": theirs });
    await update(w);
    const status = await wait(w);
    expect(status).toStartWith("[feat] stuck: The update from main failed");
    expect(status).toContain("secrets/key.txt");
    expect(onBranch(w, "rev-parse")).toBe(old);
    expect(edits(w)).toEqual([]);
  });
});

/** A check that main brings along, which the feature's code does not pass yet. */
const NEEDS_FIXED = `if (!(await Bun.file("fixed.txt").exists())) {
  console.log("needs fixed.txt");
  process.exit(1);
}
`;

const APP = `const app = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("THE APP") });
console.log("ready http://127.0.0.1:" + app.port);
`;
