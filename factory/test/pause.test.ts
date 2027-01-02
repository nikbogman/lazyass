// Pause, resume and the usage limit.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { usageLimit } from "../src/agents/usage-limit.ts";
import { cleanup, until, world } from "./helpers.ts";

setDefaultTimeout(180_000);
afterAll(cleanup);

const task1 = { write: { "feature.txt": "done" }, commit: true };
const task2 = { write: { "part.txt": "two" }, commit: true };
type World = ReturnType<typeof world>;
const start = (w: World) => w.cli(["start", "--name", "feat", "add the feature"]);
const out = async (w: World, ...args: string[]) => (await w.cli(args)).out;
const agents = (w: World) => w.calls().map((c) => c.agent);
const HOUR = 3_600_000;

test("the Claude limit messages", () => {
  const now = Date.UTC(2026, 11, 27, 13, 0); // a Sunday
  const at = (text: string) => {
    const t = usageLimit(text, now);
    return t && new Date(t).toISOString().slice(0, 16);
  };
  expect(at("You've hit your session limit · resets 3:45pm (UTC)")).toBe("2026-12-27T15:45");
  expect(at("You've hit your session limit · resets 9am (UTC)")).toBe("2026-12-28T09:00");
  expect(at("You've hit your weekly limit · resets Mon 12:00am (UTC)")).toBe("2026-12-28T00:00");
  expect(at("You’ve hit your Opus limit · resets Dec 29, 3pm (UTC)")).toBe("2026-12-29T15:00");
  expect(at("You've hit your weekly limit · resets Jan 2 at 5pm (Europe/Amsterdam)")).toBe("2027-01-02T16:00");
  expect(at("You've hit your session limit · resets 12:55pm (UTC)")).toBe("2026-12-27T13:01"); // just past: not tomorrow
  expect(at(`Claude AI usage limit reached|${now / 1000 + 7200}`)).toBe("2026-12-27T15:00");
  // No time to be read: half an hour.
  expect(at("You've hit your limit")).toBe("2026-12-27T13:30");
  expect(at("You've hit your session limit · resets 3pm (Nowhere/Else)")).toBe("2026-12-27T13:30");
  for (const text of [
    "You've hit your monthly spend limit",
    "Server is temporarily limiting requests",
    "I added the usage limit reached message.",
    "API Error: 500",
  ])
    expect([text, usageLimit(text, now)]).toEqual([text, undefined]);
});

describe.concurrent("pause", () => {
  test("finishes the task, and resume takes the next one", async () => {
    const w = world({ scenario: { dispatch: ["feature"], build: [{ ...task1, gate: "a" }, task2] } });
    await start(w);
    await w.atGate("a");
    expect(await out(w, "resume", "feat")).toBe("[feat] is not paused: it is running.");
    expect(await out(w, "pause", "feat")).toBe("[feat] pausing after this task.");
    expect(await out(w, "pause", "feat")).toBe("[feat] is already pausing after this task.");
    expect(await out(w, "status", "feat")).toStartWith("[feat] pausing after this task: task 1/2");
    w.go("a");
    expect(await out(w, "status", "feat", "--wait")).toStartWith("[feat] paused by you, at: task 2/2");
    expect(agents(w)).toEqual(["dispatcher", "planner", "builder"]);
    expect(await out(w, "pause", "feat")).toBe("[feat] is already paused. Continue with: lazyass resume feat");
    expect(await out(w, "steer", "feat", "why?")).toContain(
      "It is read now, and the thread stays paused until: lazyass resume feat",
    );

    expect(await out(w, "resume", "feat")).toBe("[feat] resumed.");
    expect(await out(w, "status", "feat", "--wait")).toStartWith("[feat] done");
    expect(w.state().messages.map((m: any) => m.words)).toEqual(["why?"]);
    expect(await out(w, "pause", "feat")).toBe("[feat] is done: nothing to pause.");
  });

  test("--now stops at once, and the unfinished task runs again with its work kept", async () => {
    const hang = { write: { "wip.txt": "half" }, hang: true };
    const w = world({ scenario: { dispatch: ["feature"], build: [task1, hang, task2] } });
    await start(w);
    await until(() => existsSync(join(w.scenario, "child.pid")), 150_000);
    expect(await out(w, "pause", "feat", "--now")).toBe("[feat] paused. Continue with: lazyass resume feat");
    expect(await out(w, "status", "feat")).toStartWith("[feat] paused by you, at: task 2/2");
    await out(w, "resume", "feat");
    expect(await out(w, "status", "feat", "--wait")).toStartWith("[feat] done");
    expect(w.calls()[4].prompt).toContain("Task 2 of 2");
    expect(w.files(w.origin, "lazyass/feat")).toContain("wip.txt");
    expect(agents(w)).toEqual(["dispatcher", "planner", "builder", "builder", "builder", "reviewer"]);
  });

  test("cancel from paused keeps the work", async () => {
    const w = world({ scenario: { dispatch: ["feature"], build: [{ ...task1, gate: "a" }] } });
    await start(w);
    await w.atGate("a");
    await out(w, "pause", "feat");
    w.go("a");
    await out(w, "status", "feat", "--wait");
    expect(await out(w, "cancel", "feat")).toBe("[feat] cancelled. The work is kept on branch lazyass/feat.");
    expect(w.files(w.project, "lazyass/feat")).toContain("feature.txt");
  });
});

describe.concurrent("usage limit", () => {
  test("is no attempt: the same step is repeated after the reset", async () => {
    // Three real attempts are allowed; the limited calls are not among them.
    const limited = { limit: 500 };
    const w = world({ scenario: { build: [limited, limited, limited, { write: { "feature.txt": "no" } }, limited] } });
    expect(await w.feature()).toStartWith("[feat] done");
    expect(
      w
        .calls()
        .slice(1)
        .map((c) => c.level),
    ).toEqual(["standard", "standard", "standard", "standard", "strong", "strong"]);
    expect(w.state().attempts).toBe(0);
  });

  test("status says so, --wait keeps waiting, and pause works at once", async () => {
    const w = world({ scenario: { build: [{ write: { "wip.txt": "half" }, limit: HOUR }] } });
    await start(w);
    await until(async () => (await out(w, "status", "feat")).startsWith("[feat] waiting for a usage limit"), 150_000);
    let returned = false;
    const waiting = out(w, "status", "feat", "--wait").then((o) => ((returned = true), o));
    await Bun.sleep(1500);
    expect(returned).toBe(false);
    expect(await out(w, "pause", "feat")).toBe("[feat] paused. Continue with: lazyass resume feat");
    expect(await waiting).toStartWith("[feat] paused by you, at: build, attempt 1");

    await out(w, "resume", "feat");
    expect(await out(w, "status", "feat", "--wait")).toStartWith("[feat] done");
    expect(w.files(w.origin, "lazyass/feat")).toContain("wip.txt");
  });

  test("cancel works while waiting", async () => {
    const w = world({ scenario: { build: [{ limit: HOUR }] } });
    await start(w);
    await until(async () => (await out(w, "status", "feat")).includes("usage limit"), 150_000);
    expect(await out(w, "cancel", "feat")).toContain("[feat] cancelled");
    expect(await out(w, "status")).toBe("[feat] cancelled");
  });
});
