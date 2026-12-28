// state.json: files saved by earlier versions, and damaged ones.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, commitToMain, sh, world, write } from "./helpers.ts";

setDefaultTimeout(180_000);
afterAll(cleanup);

/** Made by the code from before the state was split by status, 2026-12-28. "first" is from the first version. */
const OLD = JSON.parse(readFileSync(join(import.meta.dir, "old-states.json"), "utf8"));
const REQUEST = "add the feature";
const DAMAGED = /features[\\/]feat[\\/]state\.json is damaged: [^\n]+$/;

type World = ReturnType<typeof world>;
const put = (w: World, name: string, state: unknown) =>
  write(w.home, { [`features/${name}/state.json`]: typeof state === "string" ? state : JSON.stringify(state) });
const out = async (w: World, ...args: string[]) => (await w.cli(args)).out;

/** The real feature goes on from the old file, which is only given the real paths. */
function swap(w: World, old: object) {
  const { project, baseSha } = w.state();
  put(w, "feat", { ...old, project, baseSha });
}

describe.concurrent("old state files", () => {
  test("status shows every one", async () => {
    const w = world();
    for (const [name, state] of Object.entries<object>(OLD)) put(w, name, { ...state, name });
    put(w, "no-url", { ...OLD.done, name: "no-url", prUrl: undefined });
    expect((await out(w, "status")).split("\n")).toEqual([
      "[cancelled] cancelled",
      "[done] done: https://github.example/pr/1",
      "[first] stuck: Checks still fail after 3 attempts.",
      "[no-url] done: ",
      "[paused] paused by you, at: task 2/2",
      "[stuck] stuck: Checks still fail after 3 attempts.",
      "[waiting] waiting for an answer: Delete the old scores too? Recommended: no",
    ]);
    expect(await out(w, "status", "done")).toContain("Map: 1 screen changed since the map last described it.");
    expect(await out(w, "cancel", "cancelled")).toBe("[cancelled] already cancelled.");
    expect(await out(w, "pause", "done")).toBe("[done] is done: nothing to pause.");
  });

  test("a paused one goes on where it was", async () => {
    const task1 = { write: { "feature.txt": "done" }, commit: true };
    const w = world({ scenario: { dispatch: ["feature"], build: [{ ...task1, gate: "a" }] } });
    await w.cli(["start", "--name", "feat", REQUEST]);
    await w.atGate("a");
    await out(w, "pause", "feat");
    w.go("a");
    await out(w, "status", "feat", "--wait");
    swap(w, OLD.paused);
    expect(await out(w, "resume", "feat")).toBe("[feat] resumed.");
    expect(await out(w, "status", "feat", "--wait")).toStartWith("[feat] done");
    expect(w.calls().map((c) => c.agent)).toEqual(["dispatcher", "planner", "builder", "builder", "reviewer"]);
    expect(w.calls()[3].prompt).toContain("Task 2 of 2");
  });

  test("a paused one is updated from main when it goes on", async () => {
    const task1 = { write: { "feature.txt": "done" }, commit: true };
    const w = world({ scenario: { dispatch: ["feature"], build: [{ ...task1, gate: "a" }, task1, task1] } });
    await w.cli(["start", "--name", "feat", REQUEST]);
    await w.atGate("a");
    await out(w, "pause", "feat");
    w.go("a");
    await out(w, "status", "feat", "--wait");
    swap(w, OLD.paused);
    commitToMain(w.project, { "feature.txt": "from main" });
    await out(w, "resume", "feat");
    expect(await out(w, "status", "feat", "--wait")).toStartWith("[feat] done");
    expect(sh(w.origin, "git", "log", "--merges", "--format=%s", "lazyass/feat")).toBe("Merge main into lazyass/feat");
  });

  test("a paused one can be resumed into the queue", async () => {
    const task1 = { write: { "feature.txt": "done" }, commit: true };
    const w = world({ scenario: { dispatch: ["feature"], build: [{ ...task1, gate: "a" }] } });
    await w.cli(["start", "--name", "feat", REQUEST]);
    await w.atGate("a");
    await out(w, "pause", "feat");
    w.go("a");
    await out(w, "status", "feat", "--wait");
    swap(w, OLD.paused);
    const others = ["a", "b", "c"].map((name) => w.own(name, { build: [{ ...task1, gate: "g" }] }));
    for (const f of others) await f.start();
    for (const f of others) await f.atGate();
    expect(await out(w, "resume", "feat")).toStartWith("[feat] queued: ");
    for (const f of others) f.go();
    expect(await out(w, "status", "feat", "--wait")).toStartWith("[feat] done");
    expect(w.calls()[3].prompt).toContain("Task 2 of 2");
  });

  test("a waiting one takes the answer, and what belonged to waiting is gone afterwards", async () => {
    const w = world({ scenario: { dispatch: ["question"] } });
    await w.feature(REQUEST);
    swap(w, OLD.waiting);
    await out(w, "steer", "feat", "keep them");
    expect(await out(w, "status", "feat", "--wait")).toStartWith("[feat] done");
    expect(w.state().question).toBeUndefined();
  });

  test("a stuck one can be handed over again, and be cancelled", async () => {
    const no = { write: { "feature.txt": "no" }, commit: true };
    const w = world({ scenario: { build: [no, no, no] } });
    await w.feature(REQUEST);
    for (const old of [OLD.stuck, OLD.first]) {
      swap(w, old);
      expect(await out(w, "run", "feat")).toBe("[feat] stuck: Checks still fail after 3 attempts.");
    }
    expect(await out(w, "cancel", "feat")).toContain("[feat] cancelled");
    expect(w.state().reason).toBeUndefined();
  });
});

test("a damaged state file is named", async () => {
  const w = world();
  const { reason: _, ...noReason } = OLD.stuck;
  const noQueuedAt = { ...OLD.paused, status: "queued" };
  const wrong = [noReason, noQueuedAt, { ...OLD.done, phase: "x" }, { ...OLD.done, plan: {} }];
  const damaged = ["", '{"name": "feat"', "[]", "{}", ...wrong];
  for (const state of damaged) {
    put(w, "feat", state);
    const r = await w.cli(["status", "feat"]);
    expect([r.code, r.out]).toEqual([1, ""]);
    expect(r.err).toMatch(DAMAGED);
  }
  expect((await w.cli(["cancel", "feat"])).err).toMatch(DAMAGED);
  expect(await out(w, "clean")).toMatch(DAMAGED);
  expect(await out(w, "status")).toMatch(/^\[feat\] can't be read: .*features[\\/]feat[\\/]state\.json$/);
});
