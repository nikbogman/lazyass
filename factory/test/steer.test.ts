// Messages to a live feature: changes, questions, answers, and none of them lost.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { parseReply } from "../src/agents/parse.ts";
import { killTree } from "../src/process.ts";
import { PLAN } from "./fake.ts";
import { cleanup, sh, until, world } from "./helpers.ts";

setDefaultTimeout(180_000);
afterAll(cleanup);

const task1 = { write: { "feature.txt": "done" }, commit: true };
const task2 = { write: { "part.txt": "two" }, commit: true };
const task3 = { write: { "stars.txt": "three" }, commit: true };
const PLAN3 = `${PLAN}\n## Task 3: Show stars\nWrite stars.txt.\n`;
const WORDS = "use golden stars, please";

type World = ReturnType<typeof world>;
const start = (w: World) => w.cli(["start", "--name", "feat", "add the feature"]);
const steer = async (w: World, words = WORDS) => (await w.cli(["steer", "feat", words])).out;
const wait = async (w: World) => (await w.cli(["status", "feat", "--wait"])).out;
const agents = (w: World) =>
  w.calls().map((c) => (c.permissions.allow.includes("Edit(./.lazyass/reply.md)") ? "reply" : c.agent));
const of = (w: World, agent: string) => w.calls().filter((_, i) => agents(w)[i] === agent);

/** Nothing that left the machine holds the user's later words. */
function notPushed(w: World, words = WORDS) {
  expect(sh(w.origin, "git", "log", "-p", "main..lazyass/feat")).not.toContain(words);
  expect(JSON.stringify(w.gh())).not.toContain(words);
}

test("the reply format", () => {
  const spec =
    "## Request\nadd it\n\n## Recipe\nquick\n\n## Goal\nx\n\n## Out of scope\ny\n\n## Assumptions\nNone\n\n## Done when\n- [ ] z\n";
  expect(parseReply("## Answer\nBecause.\n", "add it")).toEqual({ answer: "Because." });
  expect(parseReply("## Question\nDrop it? Recommended: no", "add it")).toEqual({
    question: "Drop it? Recommended: no",
  });
  expect(parseReply(`## Change\nWill do.\n\n${spec}`, "add it")).toMatchObject({ ack: "Will do.", recipe: "quick" });
  const bad = [
    "",
    "Sure!",
    "## Answer\n",
    `## Change\n${spec}`,
    `## Change\nWill do.\n\n${spec.replace("add it", "something else")}`,
    `## Change\nWill do.\n\n${spec.replace("quick", "question: really? Recommended: no")}`,
  ];
  for (const text of bad) expect([text, "error" in parseReply(text, "add it")]).toEqual([text, true]);
});

describe.concurrent("steer", () => {
  test("a change takes effect before the next task, and the Planner and Reviewer see it", async () => {
    const w = world({
      scenario: { dispatch: ["feature"], plan: [PLAN, PLAN3], build: [{ ...task1, gate: "a" }, task2, task3] },
    });
    await start(w);
    await w.atGate("a");
    expect(await steer(w)).toBe("[feat] message saved. It is read before the next step.");
    const waiting = w.cli(["steer", "feat", "--wait", "-"], { stdin: "and no emoji\n" });
    await until(async () => (await w.cli(["status", "feat"])).out.includes("and no emoji"));
    w.go("a");

    expect((await waiting).out).toEndWith("[feat] Will do: the new way");
    expect(await wait(w)).toStartWith("[feat] done");
    // Two messages, in order, then one revision.
    expect(agents(w)).toEqual([
      "dispatcher",
      "planner",
      "builder",
      "reply",
      "reply",
      "planner",
      "builder",
      "builder",
      "reviewer",
    ]);
    const [first, second] = of(w, "reply");
    expect(first.prompt).toContain(`## The new message (the user's exact words)\n${WORDS}`);
    expect(first.prompt).not.toContain("and no emoji");
    expect(second.prompt).toContain(WORDS);
    expect(second.prompt).toContain("## The new message (the user's exact words)\nand no emoji");
    expect(first.permissions.allow).toEqual(["Read(./**)", "Edit(./.lazyass/reply.md)"]);
    const revision = of(w, "planner")[1].prompt;
    for (const part of [WORDS, "and no emoji", "Tasks 1 to 1 are done", "## Task 1: Write the feature", "The new way"])
      expect(revision).toContain(part);
    expect(of(w, "builder")[1].prompt).toContain("Task 2 of 3");
    for (const part of [WORDS, "and no emoji", "The new way"]) expect(of(w, "reviewer")[0].prompt).toContain(part);
    expect(w.gh()[0].body).toContain("## Goal\nThe new way");
    notPushed(w);
    notPushed(w, "and no emoji");
  });

  test("a question leaves spec and plan alone", async () => {
    const w = world({
      scenario: {
        dispatch: ["feature"],
        reply: ["answer: Because it is simpler."],
        build: [{ ...task1, gate: "a" }, task2],
      },
    });
    await start(w);
    await w.atGate("a");
    const { spec } = w.state();
    const asked = w.cli(["steer", "feat", "--wait", "why that way?"]);
    await until(async () => (await w.cli(["status", "feat"])).out.includes("why that way?"));
    w.go("a");
    expect((await asked).out).toEndWith("[feat] Because it is simpler.");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(w.state().spec).toBe(spec);
    expect(agents(w)).toEqual(["dispatcher", "planner", "builder", "reply", "builder", "reviewer"]);
  });

  test("an answer continues a waiting feature", async () => {
    const w = world({ scenario: { dispatch: ["question"], reply: ["answer: Because old ones clutter.", "change"] } });
    expect(await w.feature()).toStartWith("[feat] waiting for an answer: Delete the old scores too? Recommended: no\n");
    expect((await w.cli(["pause", "feat"])).out).toContain("waiting for an answer, so nothing is running");

    const why = await w.cli(["steer", "feat", "--wait", "why?"]);
    expect(why.out).toBe("[feat] message saved; continuing.\n[feat] Because old ones clutter.");
    expect(await wait(w)).toStartWith("[feat] waiting for an answer: Delete the old scores too?");

    await steer(w, "yes, delete them");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(agents(w)).toEqual(["dispatcher", "reply", "reply", "builder"]);
    expect(of(w, "reply")[1].prompt).toContain("## Your open question to the user\nDelete the old scores too?");
    notPushed(w, "yes, delete them");
  });

  test("a new question back ends the run until it is answered", async () => {
    const w = world({
      scenario: {
        dispatch: ["feature"],
        reply: ["question: Drop the table? Recommended: no"],
        build: [{ ...task1, gate: "a" }, task2],
      },
    });
    await start(w);
    await w.atGate("a");
    await steer(w);
    w.go("a");
    expect(await wait(w)).toStartWith("[feat] waiting for an answer: Drop the table? Recommended: no");
    expect(agents(w)).toEqual(["dispatcher", "planner", "builder", "reply"]);
    expect(w.state().task).toBe(1);
    expect((await w.cli(["cancel", "feat"])).out).toContain("[feat] cancelled");
    expect((await w.cli(["steer", "feat", "no"])).err).toContain(
      "[feat] is cancelled and can't be steered. Start a new feature",
    );
  });

  test("a change after the review started is built and reviewed again, with fresh rounds", async () => {
    const blocking = "## Blocking B1: broken\nIn part.txt.\n";
    const w = world({
      scenario: {
        dispatch: ["feature"],
        plan: [PLAN, PLAN, PLAN3],
        review: [{ gate: "r", text: blocking }],
        build: [task1, task2, task3],
      },
    });
    await start(w);
    await w.atGate("r");
    await steer(w);
    w.go("r");
    expect(await wait(w)).toStartWith("[feat] done");
    // The old finding isn't fixed on its own, and a plan with nothing new to build is refused.
    expect(agents(w).slice(4)).toEqual(["reviewer", "reply", "planner", "planner", "builder", "reviewer"]);
    expect(of(w, "planner")[2].prompt).toContain("Tasks 1 to 2 are done. Add at least one after them");
    expect(w.state().roundsFrom).toBe(1);
  });

  test("a message sent during the handover is not lost", async () => {
    const w = world({ scenario: { build: [task1, { write: { "stars.txt": "three" }, commit: true }] } });
    writeFileSync(join(w.scenario, "gh-gate"), "");
    await start(w);
    await until(() => existsSync(join(w.scenario, "at-gh")), 150_000);
    await steer(w);
    rmSync(join(w.scenario, "gh-gate"));
    expect(await wait(w)).toStartWith("[feat] done: https://github.example/pr/1");
    expect(agents(w)).toEqual(["dispatcher", "builder", "reply", "builder"]);
    expect(w.files(w.origin, "lazyass/feat")).toContain("stars.txt");
    const edit = w.gh().find((c) => c.args[1] === "edit");
    expect(edit.body).toContain("## Goal\nThe new way");
    expect((await w.cli(["steer", "feat", "more"])).err).toContain("[feat] is done and can't be steered");
    notPushed(w);
  });

  test("a message survives a killed run, and is handled once", async () => {
    const w = world({
      scenario: { dispatch: ["feature"], reply: [{ hang: true }], build: [{ ...task1, gate: "a" }, task2] },
    });
    await start(w);
    await w.atGate("a");
    await steer(w);
    w.go("a");
    const pid = join(w.scenario, "child.pid");
    await until(() => existsSync(pid), 150_000);
    await killTree(w.state().pid);
    await until(async () => (await w.cli(["status", "feat"])).out.includes("dead"));
    expect(await steer(w, "second")).toContain("the run stopped unexpectedly. Continue with: lazyass resume feat");

    expect((await w.cli(["resume", "feat"])).out).toBe("[feat] resumed.");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(w.state().messages.map((m: any) => m.words)).toEqual([WORDS, "second"]);
    expect(agents(w).filter((a) => a === "reply")).toHaveLength(3); // the killed one, and one per message
  });
});
