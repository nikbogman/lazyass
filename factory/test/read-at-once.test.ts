// A message is read while the work goes on: what the Dispatcher says shows at once, and a change waits for the step.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { killTree } from "../src/process.ts";
import { PLAN } from "./fake.ts";
import { cleanup, commitToMain, running, until, world } from "./helpers.ts";

setDefaultTimeout(180_000);
afterAll(cleanup);

const task1 = { write: { "feature.txt": "done" }, commit: true };
const task2 = { write: { "part.txt": "two" }, commit: true };
const QUESTION = "question: Drop the table? Recommended: no";

type World = ReturnType<typeof world>;
const start = (w: World) => w.cli(["start", "--name", "feat", "add the feature"]);
const steer = async (w: World, words: string) => (await w.cli(["steer", "feat", words])).out;
const status = async (w: World) => (await w.cli(["status", "feat"])).out;
const wait = async (w: World) => (await w.cli(["status", "feat", "--wait"])).out;
const agents = (w: World) =>
  w.calls().map((c) => (c.permissions.allow.includes("Edit(./.lazyass/reply.md)") ? "reply" : c.agent));
const replies = (w: World) => w.calls().filter((_, i) => agents(w)[i] === "reply");
const handled = (w: World, n: number) => until(() => w.state().messages?.length === n, 150_000);
const words = (w: World) => w.state().messages.map((m: { words: string }) => m.words);
/** Two tasks, the first Builder held. */
const held = (o: { reply?: unknown[]; build?: object[] } = {}) =>
  world({
    scenario: { dispatch: ["feature"], reply: o.reply, build: o.build ?? [{ ...task1, gate: "a" }, task2] },
  });

describe.concurrent("read at once", () => {
  test("with a Builder held, a question is answered, a change acknowledged and a question back shown", async () => {
    const w = held({ reply: ["answer: Because it is simpler.", "change", QUESTION, "change: Keep it"] });
    await start(w);
    await w.atGate("a");
    const { spec } = w.state();

    const why = await w.cli(["steer", "feat", "--wait", "why that way?"]);
    expect(why.out).toEndWith("[feat] Because it is simpler.");
    const change = await w.cli(["steer", "feat", "--wait", "use golden stars"]);
    expect(change.out).toEndWith("[feat] Will do: the new way");
    expect(w.state().spec).toBe(spec); // the step goes on with what it was given

    await steer(w, "and the old table?");
    expect(await wait(w)).toStartWith("[feat] running: task 1/2; has a question: Drop the table? Recommended: no");
    await steer(w, "no");
    await handled(w, 4);
    expect(agents(w)).toEqual(["dispatcher", "planner", "builder", "reply", "reply", "reply", "reply"]);
    expect(w.state().status).toBe("running");

    w.go("a");
    expect(await wait(w)).toStartWith("[feat] done");
  });

  test("three messages are handled in order, the last knowing the first two, and the change is built once", async () => {
    const w = held({ reply: ["change: Stars", "change: Gold stars", "answer: Yes."] });
    await start(w);
    await w.atGate("a");
    for (const m of ["stars", "golden ones", "both?"]) await steer(w, m);
    await handled(w, 3);
    const [, second, third] = replies(w);
    expect(second.prompt).toContain("## Current spec\n## Request");
    expect(second.prompt).toContain("## Goal\nStars");
    expect(third.prompt).toContain("## Goal\nGold stars");
    expect(third.prompt).toContain("Will do: Stars");

    w.go("a");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(words(w)).toEqual(["stars", "golden ones", "both?"]);
    // One revision for both changes.
    expect(agents(w).filter((a) => a === "planner")).toHaveLength(2);
    expect(w.state().spec).toContain("## Goal\nGold stars");
    expect(w.gh().filter((c) => c.args[1] === "create")).toHaveLength(1);
  });

  test("a question without an answer lets the task finish, checks included, and then waits", async () => {
    const w = held({ reply: [QUESTION] });
    await start(w);
    await w.atGate("a");
    await steer(w, "hm");
    await handled(w, 1);
    w.go("a");
    await until(() => w.state().status === "waiting", 150_000);
    expect(w.state().task).toBe(1);
    expect(agents(w)).toEqual(["dispatcher", "planner", "builder", "reply"]);
  });

  test("a Dispatcher that fails leaves the Builder's work whole", async () => {
    const w = held({ reply: ["Sure!", "Sure!"] });
    await start(w);
    await w.atGate("a");
    await steer(w, "stars");
    await until(() => replies(w).length === 2, 150_000);
    expect(w.state().status).toBe("running");
    w.go("a");
    expect(await wait(w)).toStartWith("[feat] stuck: The Dispatcher's reply.md was rejected twice.");
    expect(w.state().task).toBe(1);
    expect(w.files(w.origin, "lazyass/feat")).toContain("feature.txt");
  });

  test("a usage limit of the Dispatcher holds only the message, and the thread says so", async () => {
    const w = held({ reply: [{ limit: 4000 }, "change"] });
    await start(w);
    await w.atGate("a");
    await steer(w, "stars");
    await until(async () => (await status(w)).includes("once the usage limit allows"), 150_000);
    expect(w.state().limitUntil).toBeUndefined();
    await handled(w, 1);
    expect(await status(w)).not.toContain("once the usage limit");
    w.go("a");
    expect(await wait(w)).toStartWith("[feat] done");
  });

  test("a step that ends before the limit does waits for the message, and a pause works then", async () => {
    const w = held({ reply: [{ limit: 3_600_000 }, "change"] });
    await start(w);
    await w.atGate("a");
    await steer(w, "stars");
    await until(() => w.state().readsAt, 150_000);
    w.go("a");
    await until(() => w.state().limitUntil, 150_000);
    expect(w.state().task).toBe(1);
    await w.cli(["pause", "feat"]);
    await until(() => w.state().status === "paused", 150_000);
    expect(w.state().messages).toBeUndefined();
    await w.cli(["resume", "feat"]);
    expect(await wait(w)).toStartWith("[feat] done");
    expect(words(w)).toEqual(["stars"]);
  });

  test.each([
    ["being read", [{ hang: true }, "change"], 0],
    ["read but not applied", ["change"], 1],
    ["with its question open", [QUESTION], 1],
  ])("killed while a message is %s, resume loses and repeats nothing", async (moment, reply, read) => {
    const w = held({ reply, build: [{ ...task1, gate: "a" }, task1, task2] });
    await start(w);
    await w.atGate("a");
    await steer(w, "stars");
    if (read) await handled(w, 1);
    else await until(() => existsSync(join(w.scenario, "child.pid")), 150_000);
    await killTree(w.state().pid);
    await until(async () => (await status(w)).includes("dead"));
    w.go("a");
    await w.cli(["resume", "feat"]);
    if (moment === "with its question open") await until(() => w.state().status === "waiting", 150_000);
    const end = await wait(w);
    expect(words(w)).toEqual(["stars"]);
    expect(replies(w)).toHaveLength(read ? 1 : 2);
    if (moment === "with its question open")
      expect(end).toStartWith("[feat] waiting for an answer: Drop the table? Recommended: no");
    else {
      expect(end).toStartWith("[feat] done");
      expect(w.state().spec).toContain("## Goal\nThe new way");
      expect(agents(w).filter((a) => a === "planner")).toHaveLength(2);
    }
  });

  test("killed with the answer to the first question read, resume builds it and asks nothing again", async () => {
    const w = world({ scenario: { dispatch: ["question"], reply: ["change"] } });
    await w.feature();
    const spec = join(w.worktree(), ".lazyass", "spec.md");
    rmSync(spec, { recursive: true, force: true });
    mkdirSync(join(spec, "x"), { recursive: true }); // applying it fails here
    await steer(w, "keep them");
    await until(() => w.state().status === "stuck", 150_000);
    rmSync(spec, { recursive: true });
    await w.cli(["resume", "feat"]);
    expect(await wait(w)).toStartWith("[feat] done");
    expect(agents(w)).toEqual(["dispatcher", "reply", "builder"]);
  });

  test.each(["pause --now", "cancel"])("%s leaves neither agent running", async (command) => {
    const w = held({ reply: [{ hang: true }] });
    await start(w);
    await w.atGate("a");
    await steer(w, "stars");
    const file = join(w.scenario, "child.pid");
    await until(() => existsSync(file), 150_000);
    const run = w.state().pid;
    const child = Number(await Bun.file(file).text());
    await w.cli([...command.split(" ").slice(0, 1), "feat", ...command.split(" ").slice(1)]);
    await until(() => !running(run) && !running(child));
  });

  test("a normal pause lets the message be read first", async () => {
    const w = held({ reply: [{ gate: "m", text: "change" }] });
    await start(w);
    await w.atGate("a");
    await steer(w, "stars");
    await w.atGate("m");
    await w.cli(["pause", "feat"]);
    w.go("a");
    await until(() => w.state().task === 1, 150_000);
    expect(w.state().status).toBe("running");
    w.go("m");
    await until(() => w.state().status === "paused", 150_000);
    expect(words(w)).toEqual(["stars"]);
    await w.cli(["resume", "feat"]);
    expect(await wait(w)).toStartWith("[feat] done");
    expect(agents(w).filter((a) => a === "reply")).toHaveLength(1);
  });
});

const PLAN3 = `${PLAN}\n## Task 3: Show stars\nWrite stars.txt.\n`;
const seen = (plan: string) => plan.replace("## Task 1", "## Visible\nyes: the list\n\n## Task 1");
/** A command that holds while the scenario folder has a file "hold", and says that it does. */
const GATE = `import { existsSync, writeFileSync } from "node:fs";
const dir = process.env.SCENARIO;
if (existsSync(dir + "/hold")) {
  writeFileSync(dir + "/at-s", "");
  while (!existsSync(dir + "/go-s")) await Bun.sleep(50);
}
`;
const gated = (key: "setup" | "check", build?: object[]) =>
  world({
    scenario: { build },
    config: {
      check: ["bun check.ts"],
      ...{ [key]: key === "check" ? ["bun gate.ts", "bun check.ts"] : ["bun gate.ts"] },
    },
    files: { "gate.ts": GATE },
  });

/** Each holds one step at gate "s", and says how far the feature is by then. */
const steps = {
  planning: { dispatch: ["feature"], plan: [{ gate: "s" }] },
  review: { dispatch: ["feature"], plan: [PLAN, PLAN3], review: [{ gate: "s" }] },
  "the app check": { dispatch: ["feature"], plan: [seen(PLAN), seen(PLAN3)], verify: [{ gate: "s" }] },
};

describe.concurrent("read next to any step", () => {
  test.each(["setup", "check"] as const)("%s", async (key) => {
    const w = gated(key);
    writeFileSync(join(w.scenario, "hold"), "");
    await start(w);
    await w.atGate("s");
    expect((await w.cli(["steer", "feat", "--wait", "use golden stars"])).out).toEndWith("[feat] Will do: the new way");
    w.go("s");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(w.state().spec).toContain("## Goal\nThe new way");
  });

  test("an update from main: it is finished, and then the change is built", async () => {
    // The work, the repair of the conflict, then the change.
    const w = gated("check", [task1, task1, { write: { "stars.txt": "three" }, commit: true }]);
    await w.feature();
    commitToMain(w.project, { "feature.txt": "bad" }, "conflict");
    writeFileSync(join(w.scenario, "hold"), "");
    await w.cli(["update", "feat"]);
    await w.atGate("s");
    expect((await w.cli(["steer", "feat", "--wait", "use golden stars"])).out).toEndWith("[feat] Will do: the new way");
    expect(w.state().updating).toBeDefined();
    w.go("s");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(w.state().updated).toBeDefined();
    expect(w.state().updating).toBeUndefined();
    expect(w.files(w.origin, "lazyass/feat")).toContain("stars.txt");
    expect(w.gh().filter((c) => c.args[1] === "create")).toHaveLength(1);
  });

  test("a handover", async () => {
    const w = world({ scenario: { build: [task1, { write: { "stars.txt": "three" }, commit: true }] } });
    writeFileSync(join(w.scenario, "gh-gate"), "");
    await start(w);
    await until(() => existsSync(join(w.scenario, "at-gh")), 150_000);
    expect((await w.cli(["steer", "feat", "--wait", "use golden stars"])).out).toEndWith("[feat] Will do: the new way");
    rmSync(join(w.scenario, "gh-gate"));
    expect(await wait(w)).toStartWith("[feat] done");
    expect(w.files(w.origin, "lazyass/feat")).toContain("stars.txt");
    expect(w.gh().filter((c) => c.args[1] === "create")).toHaveLength(1);
  });

  test.each(Object.keys(steps) as (keyof typeof steps)[])("%s", async (name) => {
    const w = world({
      scenario: { ...steps[name], ...(name === "planning" && { plan: [{ gate: "s" }, PLAN] }) },
      ...(name === "the app check" && {
        config: {
          check: ["bun check.ts"],
          verify: { map: ".lazyass/map", start: "bun app.ts", hosts: [] },
        },
        files: {
          ".lazyass/map/README.md": "# Map\n",
          "app.ts": `const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("ok") });\nconsole.log("ready http://127.0.0.1:" + s.port);\n`,
        },
      }),
    });
    await start(w);
    await w.atGate("s");
    expect((await w.cli(["steer", "feat", "--wait", "use golden stars"])).out).toEndWith("[feat] Will do: the new way");
    w.go("s");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(w.state().spec).toContain("## Goal\nThe new way");
  });
});

const TOO_BIG = "## Change\nWill do: all of it\n\n## Request\nadd the feature\n\n## Recipe\ntoo big: it is five apps\n";
const untilWaiting = (w: World) => until(() => w.state().status === "waiting", 150_000);
const ofBuilder = (w: World) => agents(w).filter((a) => a === "builder").length;

describe.concurrent("a reading and the moment the run acts on", () => {
  test("resume keeps what a stopped Builder left and finishes the task before it asks", async () => {
    const w = held({
      reply: [QUESTION, "change"],
      build: [{ write: { "extra.txt": "x" }, gate: "a" }, { ...task1, gate: "b" }, task2, task2],
    });
    await start(w);
    await w.atGate("a");
    await steer(w, "hm");
    await handled(w, 1);
    await w.cli(["pause", "feat", "--now"]);
    await w.cli(["resume", "feat"]);
    await w.atGate("b"); // the task goes on, with the question open
    await steer(w, "no");
    await handled(w, 2);
    w.go("b");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(w.state().setupFiles).toEqual([]);
    expect(w.files(w.origin, "lazyass/feat")).toContain("extra.txt");
  });

  test("a resumed task with an open question is finished, and then it waits", async () => {
    const w = held({ reply: [QUESTION], build: [{ write: { "extra.txt": "x" }, gate: "a" }, task1] });
    await start(w);
    await w.atGate("a");
    await steer(w, "hm");
    await handled(w, 1);
    await w.cli(["pause", "feat", "--now"]);
    await w.cli(["resume", "feat"]);
    await untilWaiting(w);
    expect(w.state().task).toBe(1);
    expect(ofBuilder(w)).toBe(2);
  });

  test("a failed Dispatcher never ends as done, and keeps the change it accepted", async () => {
    const w = held({ reply: ["change: Stars", "Sure!", "Sure!"] });
    await start(w);
    await w.atGate("a");
    await steer(w, "stars");
    await handled(w, 1);
    await steer(w, "and delete the export");
    await until(() => w.state().unread, 150_000);
    expect(await steer(w, "third message")).toContain("It is not read now: the Dispatcher failed.");
    expect(await status(w)).toContain("It could not be read: the Dispatcher failed.");
    w.go("a");
    expect(await wait(w)).toStartWith("[feat] stuck: The Dispatcher's reply.md was rejected twice.");
    expect(w.state().change.spec).toContain("## Goal\nStars");
    expect(words(w)).toEqual(["stars"]);
    await steer(w, "go on");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(words(w)).toEqual(["stars", "and delete the export", "third message", "go on"]);
    expect(w.state().unread).toBeUndefined();
  });

  test("a message sent while the first spec is written is said to be read after it", async () => {
    const w = world({ scenario: { dispatch: [{ kind: "ok", gate: "d" }] } });
    await start(w);
    await w.atGate("d");
    expect(await steer(w, "stars")).toContain("It is read once the first spec is written.");
    expect(await status(w)).toContain("It is read once the first spec is written.");
    w.go("d");
    expect(await wait(w)).toStartWith("[feat] done");
  });

  test("paused during an update from main, once the message is read", async () => {
    // With a review: the last place an update can pause at.
    const w = world({
      scenario: {
        dispatch: ["feature"],
        build: [task1, task2, { ...task1, gate: "a" }],
        reply: [{ gate: "m", text: "change" }],
      },
    });
    await w.feature();
    commitToMain(w.project, { "feature.txt": "bad" }, "conflict");
    await w.cli(["update", "feat"]);
    await w.atGate("a");
    await steer(w, "stars");
    await w.atGate("m");
    await w.cli(["pause", "feat"]);
    w.go("a");
    await Bun.sleep(5000);
    expect(w.state().status).toBe("running");
    const { pid } = w.state();
    w.go("m");
    await until(() => w.state().status === "paused", 150_000);
    expect(words(w)).toEqual(["stars"]);
    await until(() => !running(pid), 15_000);
    expect((await w.cli(["cancel", "feat"])).code).toBe(0);
  });

  test("paused while the Builder sleeps for a limit, once the message is read", async () => {
    const w = world({
      scenario: { build: [{ limit: 3_600_000 }], reply: [{ gate: "m", text: "change" }] },
    });
    await start(w);
    await until(() => w.state().limitUntil, 150_000);
    await steer(w, "stars");
    await w.atGate("m");
    const pausing = w.cli(["pause", "feat"]);
    await Bun.sleep(3000);
    expect(w.state().status).toBe("running");
    const { pid } = w.state();
    w.go("m");
    await pausing;
    expect(w.state().status).toBe("paused");
    expect(words(w)).toEqual(["stars"]);
    await until(() => !running(pid), 15_000);
    expect((await w.cli(["resume", "feat"])).out).toContain("resumed");
    expect(await wait(w)).toStartWith("[feat] done");
  });

  test("paused while both wait for a limit", async () => {
    const w = world({ scenario: { build: [{ limit: 3_600_000 }], reply: [{ limit: 3_600_000 }] } });
    await start(w);
    await until(() => w.state().limitUntil, 150_000);
    await steer(w, "stars");
    await until(() => w.state().readsAt, 150_000);
    const { pid } = w.state();
    await w.cli(["pause", "feat"]);
    expect(w.state().status).toBe("paused");
    await until(() => !running(pid), 15_000);
    expect(w.state().messages).toBeUndefined();
  });

  test("a failed handover does not wait for a limit that comes while it waits", async () => {
    const w = world({ scenario: { build: [{ ...task1, gate: "a" }], reply: [{ gate: "m", limit: 3_600_000 }] } });
    const dir = w.scenario.replaceAll("\\", "/");
    const hook = join(w.origin, "hooks", "pre-receive");
    await start(w);
    await w.atGate("a");
    writeFileSync(
      hook,
      `#!/bin/sh\ntouch '${dir}/at-push'\nwhile [ ! -f '${dir}/go-push' ]; do sleep 0.1; done\nexit 1\n`,
    );
    chmodSync(hook, 0o755);
    w.go("a");
    await w.atGate("push");
    await steer(w, "stars");
    await w.atGate("m");
    w.go("push");
    await Bun.sleep(3000); // the run waits for the message by now
    w.go("m");
    await until(() => w.state().status === "stuck", 30_000);
    expect(w.state().messages).toBeUndefined();
  });

  test("a question asked during an update and answered after it is a change to finished work", async () => {
    // The work, the repair of the conflict, then the change, which changes nothing.
    const w = gated("check", [task1, task1, {}]);
    const ask = join(w.scenario, "scenario.json");
    writeFileSync(ask, JSON.stringify({ build: [task1, task1, {}], reply: [QUESTION, "change"] }));
    await w.feature();
    commitToMain(w.project, { "feature.txt": "bad" }, "conflict");
    writeFileSync(join(w.scenario, "hold"), "");
    await w.cli(["update", "feat"]);
    await w.atGate("s");
    await steer(w, "hm");
    await handled(w, 1);
    w.go("s");
    await untilWaiting(w);
    await steer(w, "no");
    expect(await wait(w)).toStartWith("[feat] stuck: The Builder changed nothing.");
  });

  test("too big on top of an accepted change keeps the accepted one", async () => {
    const w = held({ reply: ["change: Gold stars", TOO_BIG, "answer: Fine."] });
    await start(w);
    await w.atGate("a");
    await steer(w, "gold stars");
    await steer(w, "and five apps");
    await handled(w, 2);
    w.go("a");
    expect(await wait(w)).toStartWith("[feat] stuck: too big");
    expect(w.state().spec).toContain("## Goal\nGold stars");
    await steer(w, "what now?");
    await handled(w, 3);
    expect(replies(w)[2].prompt).toContain("## Goal\nGold stars");
  });

  // An update from main: it is reviewed while the question is open, or while the change waits for its end.
  test.each(["question is open", "answer is read and the change waits"])(
    "a judge does not see the messages while the %s",
    async (moment) => {
      const isAnswered = moment !== "question is open";
      const w = gated("check", [task1, task1]);
      writeFileSync(
        join(w.scenario, "scenario.json"),
        JSON.stringify({ dispatch: ["feature"], build: [task1, task2, task1], reply: [QUESTION, "change"] }),
      );
      await w.feature();
      const before = w.calls().length;
      commitToMain(w.project, { "feature.txt": "bad" }, "conflict");
      writeFileSync(join(w.scenario, "hold"), "");
      await w.cli(["update", "feat"]);
      await w.atGate("s");
      await steer(w, "drop the old table");
      await handled(w, 1);
      if (isAnswered) {
        await steer(w, "no, keep it");
        await handled(w, 2);
      }
      w.go("s");
      await w.atRest();
      const review = w
        .calls()
        .slice(before)
        .find((c) => c.agent === "reviewer");
      expect(review.prompt).not.toContain("drop the old table");
      expect(review.prompt).not.toContain("no, keep it");
    },
  );

  test("steer --wait on a thread that a failed Dispatcher left stuck waits for its reply", async () => {
    const w = held({ reply: ["Sure!", "Sure!", "answer: one", "answer: two"] });
    await start(w);
    await w.atGate("a");
    await steer(w, "stars");
    await until(() => w.state().unread, 150_000);
    w.go("a");
    await until(() => w.state().status === "stuck", 150_000);
    const go = await w.cli(["steer", "feat", "--wait", "go on"]);
    expect(go.err).toBe("");
    expect(go.out).toEndWith("[feat] two");
  });

  test("resume after a failed Dispatcher says at once that the message can be read", async () => {
    const w = world({ scenario: { build: [{ limit: 3_600_000 }], reply: ["Sure!", "Sure!", "answer: one"] } });
    await start(w);
    await until(() => w.state().limitUntil, 150_000);
    await steer(w, "stars");
    await until(() => w.state().unread, 150_000);
    await w.cli(["pause", "feat"]);
    expect(w.state().status).toBe("paused");
    await w.cli(["resume", "feat"]);
    expect(w.state().unread).toBeUndefined();
    expect(await wait(w)).toStartWith("[feat] done");
    expect(words(w)).toEqual(["stars"]);
  });

  test("a cancelled thread does not say that its unread message will be read", async () => {
    const w = held({ reply: ["Sure!", "Sure!"] });
    await start(w);
    await w.atGate("a");
    await steer(w, "stars");
    await until(() => w.state().unread, 150_000);
    await w.cli(["cancel", "feat"]);
    const out = await status(w);
    expect(out).toContain("It was not read: the thread was cancelled.");
    expect(out).not.toContain("when the thread goes on");
  });

  test("a bugfix whose test was being written finishes it before it asks", async () => {
    const check = `for (const t of new Bun.Glob("*.test").scanSync(".")) {
  const [file, want] = (await Bun.file(t).text()).split("=");
  if (await Bun.file(file).text() !== want) process.exit(1);
}
`;
    const testStep = { write: { "bug.test": "feature.txt=done" }, commit: true };
    const w = world({
      files: { "check.ts": check, "feature.txt": "bad" },
      scenario: {
        dispatch: ["bugfix"],
        reply: [QUESTION],
        build: [{ write: { "extra.txt": "x" }, gate: "a" }, testStep],
      },
    });
    await start(w);
    await w.atGate("a");
    await steer(w, "hm");
    await handled(w, 1);
    await w.cli(["pause", "feat", "--now"]);
    await w.cli(["resume", "feat"]);
    expect(await w.atRest()).toStartWith("[feat] waiting");
    expect(ofBuilder(w)).toBe(2);
    expect(w.state().test).toBeDefined();
  });
});
