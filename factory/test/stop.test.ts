// A change can stop the step that goes on, and a paused feature reads messages without going on.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { lockFile } from "../src/lock.ts";
import { PLAN } from "./fake.ts";
import { cleanup, commitToMain, CONFIG, REPO, running, sh, until, world } from "./helpers.ts";

setDefaultTimeout(180_000);
afterAll(cleanup);

const task1 = { write: { "feature.txt": "done" }, commit: true };
const task2 = { write: { "part.txt": "two" }, commit: true };
/** A commit, a change that is not committed and a new file, as a Builder that is stopped halfway may leave them. */
const halfway = {
  steps: [
    { write: { "dropped.txt": "x" }, commit: true },
    { write: { "feature.txt": "half", "junk.txt": "x" } },
    { write: { ".lazyass/progress.md": "Half of it is written." } },
  ],
};
const STOPPED = "I stopped the current task, because this changes it.";
const STOPPED_DROPPED = "I stopped the current task and dropped its unfinished work, because this changes it.";
const AFTER = "I'll do this after the current task.";
const ON_RESUME = "I'll do this once you resume.";
const QUESTION = "question: Drop the table? Recommended: no";
/** A change after the last task needs a task of its own in the new plan. */
const MORE = [PLAN, `${PLAN}\n## Task 3: Show stars\nWrite stars.txt.\n`];

type World = ReturnType<typeof world>;
const start = (w: World) => w.cli(["start", "--name", "feat", "add the feature"]);
const steer = async (w: World, words: string) => (await w.cli(["steer", "feat", words])).out;
const asked = async (w: World, words: string) => (await w.cli(["steer", "feat", "--wait", words])).out;
const status = async (w: World) => (await w.cli(["status", "feat"])).out;
const wait = async (w: World) => (await w.cli(["status", "feat", "--wait"])).out;
const agents = (w: World) =>
  w.calls().map((c) => (c.permissions.allow.includes("Edit(./.lazyass/reply.md)") ? "reply" : c.agent));
const handled = (w: World, n: number) => until(() => w.state().messages?.length === n, 150_000);
const words = (w: World) => w.state().messages.map((m: { words: string }) => m.words);
const builders = (w: World) => agents(w).filter((a) => a === "builder").length;
const pidIn = async (file: string) => {
  await until(() => existsSync(file) && readFileSync(file, "utf8"), 150_000);
  return Number(readFileSync(file, "utf8"));
};
const agentPid = (w: World) => pidIn(join(w.scenario, "child.pid"));
const inOrigin = (w: World) => w.files(w.origin, "lazyass/feat");
const commits = (w: World) => sh(w.origin, "git", "log", "--format=%s", "lazyass/feat");

/**
 * A command that holds while the scenario folder has a file "hold", and says which process it is. Its "check.beat" comes
 * back for as long as it lives: Windows soon gives the number of a process that ended to another one.
 */
const GATE = `import { existsSync, writeFileSync } from "node:fs";
const dir = process.env.SCENARIO;
if (existsSync(dir + "/hold")) {
  writeFileSync(dir + "/check.pid", String(process.pid));
  while (!existsSync(dir + "/go-s")) {
    writeFileSync(dir + "/check.beat", "");
    await Bun.sleep(50);
  }
}
`;
const isGateUp = async (w: World) => {
  rmSync(join(w.scenario, "check.beat"), { force: true });
  await Bun.sleep(1000);
  return existsSync(join(w.scenario, "check.beat"));
};

describe.concurrent("a change that stops the step", () => {
  test("stops a held Builder, drops only its task and builds the new work", async () => {
    const w = world({
      config: { ...CONFIG, copy: [".env"] },
      files: { ".env": "SECRET=1" },
      scenario: {
        dispatch: ["feature"],
        reply: [QUESTION, "stop: Do something else"],
        build: [task1, { ...halfway, hang: true }, task2],
      },
    });
    await start(w);
    const agent = await agentPid(w);
    const { pid } = w.state();
    await steer(w, "what about the table?");
    await handled(w, 1);
    expect(await asked(w, "do something else instead")).toEndWith(`Will do: Do something else\n\n${STOPPED_DROPPED}`);
    expect(await wait(w)).toStartWith("[feat] done");

    expect(inOrigin(w)).toEqual(expect.arrayContaining(["feature.txt", "part.txt"]));
    expect(inOrigin(w)).not.toContain("dropped.txt");
    expect(commits(w)).not.toContain("dropped.txt");
    expect(existsSync(join(w.worktree(), "junk.txt"))).toBe(false);
    expect(readFileSync(join(w.worktree(), "feature.txt"), "utf8")).toBe("done");
    expect(readFileSync(join(w.worktree(), ".lazyass", "progress.md"), "utf8")).not.toContain("Half of it");
    expect(readFileSync(join(w.worktree(), ".env"), "utf8")).toBe("SECRET=1");
    expect(w.state().spec).toContain("## Goal\nDo something else");
    expect(builders(w)).toBe(3); // task 1 is not built again
    // Once the change is made, those who plan and judge see all of what was said.
    for (const who of ["planner", "reviewer"]) {
      const { prompt } = w.calls().findLast((c) => c.agent === who);
      expect(prompt).toContain("what about the table?");
      expect(prompt).toContain("do something else instead");
    }
    expect(w.log().some((e) => e.stopped)).toBe(true);
    await until(() => !running(agent) && !running(pid));
  });

  test("an addition lets the step finish, and both are in the pull request", async () => {
    const w = world({
      scenario: {
        build: [
          { ...task1, gate: "a" },
          { write: { "stars.txt": "three" }, commit: true },
        ],
      },
    });
    await start(w);
    await w.atGate("a");
    expect(await asked(w, "also add stars")).toEndWith(`Will do: the new way\n\n${AFTER}`);
    w.go("a");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(inOrigin(w)).toEqual(expect.arrayContaining(["feature.txt", "stars.txt"]));
  });

  test("during check: its processes end, and the task is dropped", async () => {
    const w = world({
      config: { check: ["bun gate.ts", "bun check.ts"] },
      files: { "gate.ts": GATE },
      scenario: {
        build: [{ write: { "feature.txt": "done", "old.txt": "x" }, commit: true }, task1],
        reply: ["stop"],
      },
    });
    writeFileSync(join(w.scenario, "hold"), "");
    await start(w);
    await pidIn(join(w.scenario, "check.pid"));
    expect(await isGateUp(w)).toBe(true);
    rmSync(join(w.scenario, "hold")); // the next one runs through
    await steer(w, "something else");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(inOrigin(w)).not.toContain("old.txt");
    expect(await isGateUp(w)).toBe(false);
  });

  test.each([
    ["planning", { plan: [{ gate: "s" }, PLAN] }],
    ["review", { review: [{ gate: "s" }], plan: MORE }],
  ])("during %s", async (_, held) => {
    const w = world({ scenario: { dispatch: ["feature"], reply: ["stop"], ...held } });
    await start(w);
    await w.atGate("s"); // and never let go
    await steer(w, "something else");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(w.state().messages[0].reply).toEndWith(STOPPED);
    expect(w.state().spec).toContain("## Goal\nThe new way");
  });

  test("a Builder that sleeps for a usage limit is stopped without the wait", async () => {
    const w = world({ scenario: { build: [{ write: { "old.txt": "x" }, limit: 3_600_000 }], reply: ["stop"] } });
    await start(w);
    await until(() => w.state().limitUntil, 150_000);
    await steer(w, "something else");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(inOrigin(w)).not.toContain("old.txt");
  });

  test("a task that ended while the message was read keeps its work", async () => {
    const w = world({
      scenario: {
        dispatch: ["feature"],
        reply: [{ gate: "m", text: "stop" }],
        build: [{ ...task1, gate: "a" }, task2],
      },
    });
    await start(w);
    await w.atGate("a");
    await steer(w, "stars");
    await w.atGate("m");
    w.go("a");
    await until(() => w.state().task === 1, 150_000);
    w.go("m");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(w.state().messages[0].reply).toBe("Will do: the new way");
    expect(builders(w)).toBe(2);
    expect(commits(w)).toContain("work on feature.txt");
  });

  test("killed in the middle of a stop, resume ends in the same place", async () => {
    // The first task leaves notes, so the drop of the second has some to write back.
    const first = { steps: [task1, { write: { ".lazyass/progress.md": "Task 1 is done." } }] };
    const w = world({
      scenario: { dispatch: ["feature"], reply: ["stop"], build: [first, { ...halfway, gate: "a" }, task2] },
    });
    await start(w);
    await w.atGate("a");
    const progress = join(w.worktree(), ".lazyass", "progress.md");
    rmSync(progress, { force: true });
    // The drop fails after the reset, before it is saved. Not with empty notes: on Windows Bun writes "" over a folder.
    mkdirSync(join(progress, "x"), { recursive: true });
    await steer(w, "something else");
    await until(() => w.state().status === "stuck", 150_000);
    expect(w.state().reason).toContain("EISDIR");
    expect(w.state().change.drop).toBe(true);
    rmSync(progress, { recursive: true });
    await w.cli(["resume", "feat"]);
    expect(await wait(w)).toStartWith("[feat] done");
    expect(inOrigin(w)).not.toContain("dropped.txt");
    expect(commits(w)).not.toContain("dropped.txt");
    expect(builders(w)).toBe(3); // task 1 is not built again
  });

  test("an amended commit of a finished task does not keep the stopped task", async () => {
    const w = world({
      scenario: { dispatch: ["feature"], reply: ["stop"], build: [task1, { steps: [], gate: "a" }, task2] },
    });
    await start(w);
    await w.atGate("a");
    writeFileSync(join(w.worktree(), "old.txt"), "x");
    sh(w.worktree(), "git", "add", "old.txt");
    sh(w.worktree(), "git", "commit", "-q", "--amend", "-m", "amended");
    expect(await asked(w, "something else")).toEndWith(STOPPED_DROPPED);
    expect(await wait(w)).toStartWith("[feat] done");
    expect(inOrigin(w)).not.toContain("old.txt");
    expect(commits(w)).not.toContain("amended");
    expect(inOrigin(w)).toContain("feature.txt");
  });

  test("a drop back to a commit that is gone says so, and resets nothing", async () => {
    const w = await paused({ reply: ["stop"], build: [{ ...halfway, gate: "a" }] });
    await reader(w);
    const file = join(w.home, "features", "feat", "state.json");
    const { begun } = w.state();
    writeFileSync(file, JSON.stringify({ ...w.state(), begun: { ...begun, from: "1".repeat(40) } }));
    await steer(w, "something else");
    await handled(w, 1);
    await w.cli(["resume", "feat"]);
    expect(await wait(w)).toStartWith(`[feat] stuck: lazyass failed: The stopped task can't be dropped: the commit`);
    expect(w.state().reason).toContain("lazyass cancel feat");
    expect(existsSync(join(w.worktree(), "junk.txt"))).toBe(true);
    expect(sh(w.worktree(), "git", "log", "--format=%s")).toContain("work on dropped.txt");
  });

  test("an update from main is never stopped", async () => {
    const w = world({
      config: { check: ["bun gate.ts", "bun check.ts"] },
      files: { "gate.ts": GATE },
      scenario: { build: [task1, task1, { write: { "stars.txt": "three" }, commit: true }], reply: ["stop"] },
    });
    await w.feature();
    commitToMain(w.project, { "feature.txt": "bad" }, "conflict");
    writeFileSync(join(w.scenario, "hold"), "");
    await w.cli(["update", "feat"]);
    const check = await pidIn(join(w.scenario, "check.pid"));
    rmSync(join(w.scenario, "hold"));
    expect(await asked(w, "something else")).toEndWith(`Will do: the new way\n\n${AFTER}`);
    expect(running(check)).toBe(true);
    writeFileSync(join(w.scenario, "go-s"), "");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(w.state().updated).toBeDefined();
    expect(inOrigin(w)).toContain("stars.txt");
  });
});

/** Holds the next `git fetch` of the project: the run is past its last task, with nothing to stop. */
function holdFetch(w: World) {
  const dir = w.scenario.replaceAll("\\", "/");
  // It gives up once the folder is gone, so a test that fails leaves nothing behind.
  const gate = `touch "${dir}/at-fetch"\nwhile [ -d "${dir}" ] && [ ! -e "${dir}/go-fetch" ]; do sleep 0.1; done\nexec git-upload-pack "$@"\n`;
  writeFileSync(join(w.scenario, "fetch.sh"), gate);
  sh(w.project, "git", "config", "remote.origin.uploadpack", `sh "${dir}/fetch.sh"`);
}
/** A check that leaves a changed file behind while the scenario folder has a file "hold". */
const NOISE = `import { existsSync, writeFileSync } from "node:fs";
if (existsSync(process.env.SCENARIO + "/hold")) writeFileSync("noise.txt", "changed");
`;
/**
 * A feature whose Builder is held at "a". After it the checks end, and the run is held as it drops what they left
 * behind: at the `git reset` that restores "noise.txt", until `release`.
 */
async function heldAfterChecks(build: object[]) {
  const w = world({
    config: { check: ["bun noise.ts", "bun check.ts"] },
    files: { "noise.ts": NOISE, "noise.txt": "clean", ".gitattributes": "noise.txt filter=hold\n" },
    scenario: { reply: ["stop"], build },
  });
  await start(w);
  await w.atGate("a");
  const dir = w.scenario.replaceAll("\\", "/");
  const gate = `if [ -e "${dir}/hold" ]; then touch "${dir}/at-reset"; fi\nwhile [ -e "${dir}/hold" ]; do sleep 0.1; done\ncat\n`;
  writeFileSync(join(w.scenario, "smudge.sh"), gate);
  sh(w.project, "git", "config", "filter.hold.smudge", `sh "${dir}/smudge.sh"`);
  writeFileSync(join(w.scenario, "hold"), "");
  w.go("a");
  await w.atGate("reset");
  return { w, release: () => rmSync(join(w.scenario, "hold")) };
}
/** An app that never gets ready the first time, and says which process it is. */
const SLOW_APP = `import { existsSync, writeFileSync } from "node:fs";
const first = process.env.SCENARIO + "/app.pid";
if (!existsSync(first)) {
  writeFileSync(first, String(process.pid));
  await Bun.sleep(600_000);
}
const app = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("THE APP") });
console.log("ready http://127.0.0.1:" + app.port);
`;

describe.concurrent("a stop says what really happened", () => {
  test("after the last task, the change comes after it and the work stays", async () => {
    const w = world({
      scenario: { dispatch: ["feature"], reply: ["stop"], plan: MORE, build: [task1, { ...task2, gate: "a" }] },
    });
    await start(w);
    await w.atGate("a");
    holdFetch(w);
    w.go("a");
    await w.atGate("fetch");
    expect(await asked(w, "something else")).toEndWith(`Will do: the new way\n\n${AFTER}`);
    w.go("fetch");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(inOrigin(w)).toEqual(expect.arrayContaining(["feature.txt", "part.txt"]));
  });

  test("a check that passes right after the reply does not keep the task", async () => {
    const w = world({
      config: { check: ["bun gate.ts", "bun check.ts"] },
      files: { "gate.ts": GATE },
      scenario: {
        build: [{ write: { "feature.txt": "done", "old.txt": "x" }, commit: true }, task1],
        reply: ["stop"],
      },
    });
    writeFileSync(join(w.scenario, "hold"), "");
    await start(w);
    await pidIn(join(w.scenario, "check.pid"));
    rmSync(join(w.scenario, "hold"));
    await steer(w, "something else");
    while (!w.state().messages?.length) await Bun.sleep(5);
    writeFileSync(join(w.scenario, "go-s"), ""); // the check ends before anyone has looked for a stop
    expect(w.state().messages[0].reply).toEndWith(STOPPED_DROPPED);
    expect(await wait(w)).toStartWith("[feat] done");
    expect(inOrigin(w)).not.toContain("old.txt");
  });

  test("between passed checks and the task being saved as done, nothing is stopped", async () => {
    const { w, release } = await heldAfterChecks([
      { write: { "feature.txt": "done", "old.txt": "x" }, commit: true, gate: "a" },
      task2,
    ]);
    expect(await asked(w, "something else")).toEndWith(`Will do: the new way\n\n${AFTER}`);
    release();
    expect(await wait(w)).toStartWith("[feat] done");
    expect(inOrigin(w)).toContain("old.txt");
  });

  test("a stop after failed checks counts no attempt", async () => {
    const { w, release } = await heldAfterChecks([{ write: { "feature.txt": "bad" }, commit: true, gate: "a" }, task1]);
    expect(await asked(w, "something else")).toEndWith(STOPPED_DROPPED);
    await w.cli(["pause", "feat"]); // so that the run stops where the recipe starts again
    release();
    await until(() => w.state().status === "paused", 150_000);
    expect(w.state()).toMatchObject({ attempts: 0, change: { drop: true } });
    expect(w.state().lastFailure).toBeUndefined();
    await w.cli(["resume", "feat"]);
    expect(await wait(w)).toStartWith("[feat] done");
  });

  test("the task is stopped though the next message can't be read", async () => {
    const w = world({
      scenario: { reply: [{ gate: "m", text: "stop" }, "Sure!", "Sure!"], build: [{ ...halfway, hang: true }] },
    });
    await start(w);
    const agent = await agentPid(w);
    await steer(w, "something else");
    await w.atGate("m");
    await steer(w, "hm");
    w.go("m");
    await until(() => w.state().status === "stuck", 60_000);
    expect(w.state().messages[0].reply).toEndWith(STOPPED_DROPPED);
    expect(existsSync(join(w.worktree(), "junk.txt"))).toBe(false);
    expect(existsSync(join(w.worktree(), "dropped.txt"))).toBe(false);
    await until(() => !running(agent));
  });

  test("a stop while the app starts is no failure of the app", async () => {
    const w = world({
      config: { ...CONFIG, verify: { map: ".lazyass/map", start: "bun app.ts" } },
      files: { "app.ts": SLOW_APP, ".lazyass/map/README.md": "Sign in as test.\n" },
      scenario: {
        dispatch: ["feature"],
        reply: ["stop"],
        plan: MORE.map((p) => p.replace("## Task 1", "## Visible\nyes: the list\n\n## Task 1")),
      },
    });
    await start(w);
    const app = await pidIn(join(w.scenario, "app.pid"));
    await steer(w, "something else");
    await until(() => w.state().status === "done", 90_000);
    expect(JSON.stringify(w.state().reviews)).not.toContain("V0");
    expect(w.gh()[0].body).not.toContain("does not start");
    await until(() => !running(app));
  });
});

/** Paused with the Builder of the first task held. */
async function paused(o: { reply?: unknown[]; build?: object[]; places?: number } = {}) {
  const w = world({
    scenario: { dispatch: ["feature"], reply: o.reply, build: o.build ?? [{ ...task1, gate: "a" }, task1, task2] },
  });
  if (o.places) writeFileSync(join(w.home, "config.toml"), `features = ${o.places}\n`);
  await start(w);
  await w.atGate("a");
  await w.cli(["pause", "feat", "--now"]);
  return w;
}
const reader = async (w: World) => {
  const { pid } = w.state();
  await until(() => !running(pid), 30_000);
};

/** What a reader does first: it takes the feature, and a moment later says that it reads. Then it never ends. */
const SLOW_READER = `import { lockFile } from "${join(REPO, "factory", "src", "lock.ts").replaceAll("\\", "/")}";
const dir = process.argv[2];
const held = lockFile(dir + "/lock.db", 5000);
console.log("held");
await Bun.sleep(1500);
const up = lockFile(dir + "/reader.db", 5000);
await Bun.sleep(600_000);
console.log(held, up);
`;

describe.concurrent("a message to a paused feature", () => {
  test("resume while the process that reads it is still starting", async () => {
    const w = await paused({ reply: [] });
    await reader(w);
    const dir = join(w.home, "features", "feat");
    writeFileSync(join(w.root, "slow.ts"), SLOW_READER);
    const slow = Bun.spawn([process.execPath, join(w.root, "slow.ts"), dir], {
      stdout: "pipe",
      stderr: "inherit",
    });
    try {
      await slow.stdout.getReader().read(); // it has the feature now
      writeFileSync(join(dir, "state.json"), JSON.stringify({ ...w.state(), pid: slow.pid }));
      expect((await w.cli(["resume", "feat"])).out).toBe("[feat] resumed.");
      await slow.exited;
    } finally {
      slow.kill();
    }
    expect(await wait(w)).toStartWith("[feat] done");
  });

  test("is answered, with all places taken too, and a change is built after resume, once", async () => {
    const w = await paused({ reply: ["answer: Because.", QUESTION, "change"], places: 1 });
    const other = w.own("other", { build: [{ gate: "o" }] });
    await other.start();
    await other.atGate("o");

    expect(await asked(w, "why?")).toEndWith("[feat] Because.");
    await steer(w, "and the table?");
    await handled(w, 2);
    expect(await status(w)).toContain("has a question: Drop the table? Recommended: no");
    expect(await asked(w, "no, use stars")).toEndWith(`Will do: the new way\n\n${ON_RESUME}`);
    expect(w.state().status).toBe("paused");
    await reader(w);
    expect(builders(w)).toBe(1);
    expect(w.state().spec).toContain("## Goal\nAdd the feature");

    other.go("o");
    await other.atRest();
    await w.cli(["resume", "feat"]);
    expect(await wait(w)).toStartWith("[feat] done");
    expect(w.state().spec).toContain("## Goal\nThe new way");
    expect(agents(w).filter((a) => a === "planner")).toHaveLength(2);
  });

  test("a change that makes the unfinished task pointless drops it on resume", async () => {
    const w = await paused({ reply: ["stop"], build: [{ ...halfway, gate: "a" }, task1, task2] });
    expect(await asked(w, "something else")).toEndWith(
      "When you resume, I'll drop the unfinished task, because this changes it, and do this.",
    );
    expect(existsSync(join(w.worktree(), "junk.txt"))).toBe(true);
    await w.cli(["resume", "feat"]);
    expect(await wait(w)).toStartWith("[feat] done");
    expect(commits(w)).not.toContain("dropped.txt");
    expect(inOrigin(w)).not.toContain("junk.txt");
  });

  test("one that was paused by the version before drops nothing, and does not say it does", async () => {
    const w = await paused({ reply: ["stop"] });
    await reader(w);
    const file = join(w.home, "features", "feat", "state.json");
    writeFileSync(file, JSON.stringify({ ...w.state(), begun: true }));
    expect(await asked(w, "something else")).toEndWith(`Will do: the new way\n\n${ON_RESUME}`);
  });

  test("a message that comes as it pauses is read", async () => {
    const w = world({
      scenario: { dispatch: ["feature"], reply: ["answer: Because."], build: [{ ...task1, gate: "a" }] },
    });
    await start(w);
    await w.atGate("a");
    await w.cli(["pause", "feat"]);
    const feature = join(w.home, "features", "feat");
    // Held, so that the run waits with "paused" unsaved, after it looked for messages.
    const mail = await until(() => lockFile(join(feature, "mail.db"), 1000));
    try {
      w.go("a");
      await until(() => w.state().task === 1, 150_000);
      await Bun.sleep(2000);
      expect(w.state().status).toBe("running");
      mkdirSync(join(feature, "messages"), { recursive: true });
      writeFileSync(join(feature, "messages", `${String(Date.now()).padStart(15, "0")}-late`), "why?");
    } finally {
      mail.close();
    }
    await handled(w, 1);
    expect(w.state().status).toBe("paused");
    expect(w.state().messages[0].reply).toBe("Because.");
  });

  test("a second message in the middle of the reading is read after the first", async () => {
    const w = await paused({ reply: [{ gate: "m", text: "answer: one" }, "answer: two"] });
    await steer(w, "first");
    await w.atGate("m");
    await steer(w, "second");
    w.go("m");
    await handled(w, 2);
    expect(words(w)).toEqual(["first", "second"]);
    expect(w.state().status).toBe("paused");
    await reader(w);
  });

  test.each(["resume", "cancel"])("%s in the middle of the reading", async (command) => {
    const w = await paused({ reply: [{ hang: true }, "answer: Fine."] });
    await steer(w, "hm");
    const agent = await agentPid(w);
    const { pid } = w.state();
    w.go("a");
    expect((await w.cli([command, "feat"])).code).toBe(0);
    await until(() => !running(agent) && !running(pid));
    if (command === "cancel") return expect(w.state().status).toBe("cancelled");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(words(w)).toEqual(["hm"]);
    expect(w.state().messages[0].reply).toBe("Fine.");
  });

  test("a Dispatcher that fails leaves it paused, and the next message is tried again", async () => {
    const w = await paused({ reply: ["Sure!", "Sure!", "answer: one", "answer: two"] });
    const first = await w.cli(["steer", "feat", "--wait", "hm"]);
    expect(first.err).toContain("the message was not read: the Dispatcher failed");
    expect(w.state().status).toBe("paused");
    expect(await status(w)).toContain("It could not be read: the Dispatcher failed.");
    expect(await asked(w, "again")).toEndWith("[feat] two");
    expect(words(w)).toEqual(["hm", "again"]);
  });

  test("a usage limit holds the message, and the thread says so", async () => {
    const w = await paused({ reply: [{ limit: 3000 }, "answer: one"] });
    await steer(w, "hm");
    await until(async () => (await status(w)).includes("once the usage limit allows"), 150_000);
    await handled(w, 1);
    expect(w.state().status).toBe("paused");
  });
});
