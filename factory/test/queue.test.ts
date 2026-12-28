// Three features run at a time; the others wait in a queue.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";

import { cleanup, until, world } from "./helpers.ts";

setDefaultTimeout(180_000);
afterAll(cleanup);

const QUEUED = "3 features run at a time. It starts by itself when a place is free.";
const done = { write: { "feature.txt": "done" }, commit: true };
/** An agent that stands at its gate until the test lets it go. */
const gated = { build: [{ ...done, gate: "g" }] };

type World = ReturnType<typeof world>;
type Feature = ReturnType<World["own"]>;

/** Three features that hold all places. */
async function full(w: World, first: object = gated) {
  const running = [w.own("a", first), w.own("b", gated), w.own("c", gated)] as const;
  for (const f of running) expect(await f.start()).toStartWith(`[${f.name}] started in `);
  for (const f of running) await f.atGate();
  return running;
}

/** Starts features one after the other, so that they are queued in this order. */
async function queue(...features: Feature[]) {
  for (const f of features) expect(await f.start()).toStartWith(`[${f.name}] queued`);
}

const isQueued = async (f: Feature) => {
  expect(await f.status()).toStartWith(`[${f.name}] queued: ${QUEUED}`);
  expect(f.calls()).toEqual([]);
};

describe.concurrent("queue", () => {
  test("a fourth feature waits, and starts when one is done", async () => {
    const w = world();
    const [a] = await full(w);
    const d = w.own("d");
    expect(await d.start()).toBe(`[d] queued in ${w.state("a").project}: ${QUEUED}`);
    expect(existsSync(w.worktree("d"))).toBe(true);
    await isQueued(d);
    expect(await d.run("status")).toContain(`[d] queued: ${QUEUED}`);

    let returned = false;
    const waiting = d.run("status", "d", "--wait").then((o) => ((returned = true), o));
    await Bun.sleep(2000);
    expect(returned).toBe(false);
    expect(d.calls()).toEqual([]);
    a.go();
    expect(await waiting).toStartWith("[d] done");
    expect(w.state("d").queuedAt).toBeUndefined();
  });

  test("stuck, paused, cancelled and waiting free a place, and the longest queued starts first", async () => {
    const w = world();
    const [a, b, c] = await full(w, gated);
    const stuck = w.own("s", { build: [{ gate: "g", fail: "boom" }] });
    const asks = w.own("d", { dispatch: ["question"] });
    const [e, f] = [w.own("e", gated), w.own("f", gated)];
    await queue(asks, e, f, stuck);

    // Cancelled: `asks` starts, and its question frees the place again for `e`.
    await a.run("cancel", "a");
    await e.atGate();
    expect(await asks.status()).toStartWith("[d] waiting for an answer");
    await isQueued(f);
    await isQueued(stuck);

    await b.run("pause", "b", "--now");
    await f.atGate();
    await isQueued(stuck);

    // `stuck` gets the place of `c`, and then gets stuck itself.
    const last = w.own("h", gated);
    await queue(last);
    c.go();
    await stuck.atGate();
    await isQueued(last);
    stuck.go();
    await last.atGate();
    expect(await stuck.status()).toStartWith("[s] stuck");
  });

  test("resume joins at the end of the queue, or continues right away", async () => {
    const w = world();
    const [a, b, c] = await full(w);
    const [d, e] = [w.own("d", gated), w.own("e", gated)];
    await queue(d, e);
    await a.run("pause", "a", "--now");
    await d.atGate();
    expect(await a.run("resume", "a")).toBe(`[a] queued: ${QUEUED}`);
    expect(w.state("a").queuedAt).toBeGreaterThan(w.state("e").queuedAt);

    await b.run("pause", "b", "--now");
    await e.atGate();
    expect(await a.status()).toStartWith("[a] queued");
    await c.run("pause", "c", "--now");
    await until(async () => (await a.status()).startsWith("[a] running"), 150_000);

    // A free place and nobody queued.
    await d.run("pause", "d", "--now");
    expect(await d.run("resume", "d")).toBe("[d] resumed.");
  });

  test("a queued feature can be paused, resumed, steered and cancelled", async () => {
    const w = world();
    const running = await full(w);
    const [d, e, f, g] = [w.own("d"), w.own("e"), w.own("f", { reply: ["answer: Soon."] }), w.own("g")];
    await queue(d, e, f, g);

    expect(await d.run("pause", "d")).toBe("[d] paused. Continue with: lazyass resume d");
    expect(await e.run("pause", "e", "--now")).toBe("[e] paused. Continue with: lazyass resume e");
    expect(await d.run("resume", "d")).toBe(`[d] queued: ${QUEUED}`);
    expect(w.state("d").queuedAt).toBeGreaterThan(w.state("g").queuedAt);

    const { queuedAt } = w.state("f");
    expect(await f.run("resume", "f")).toBe(`[f] is already queued: ${QUEUED}`);
    expect(w.state("f").queuedAt).toBe(queuedAt);
    expect(await f.run("steer", "f", "how long?")).toBe("[f] message saved. It is queued, and reads it once it runs.");
    expect(await g.run("cancel", "g")).toBe("[g] cancelled. The work is kept on branch lazyass/g.");
    await isQueued(f);

    for (const r of running) r.go();
    expect(await f.run("status", "f", "--wait")).toStartWith("[f] done");
    expect(w.state("f").messages.map((m: any) => m.reply)).toEqual(["Soon."]);
    expect(await d.run("status", "d", "--wait")).toStartWith("[d] done");
    // Places are free now, and these two are still not started.
    await Bun.sleep(1500);
    expect(await e.status()).toStartWith("[e] paused by you");
    expect(await g.status()).toStartWith("[g] cancelled");
    expect([...e.calls(), ...g.calls()]).toEqual([]);
  });

  test("an answer while three others run is saved, and the feature is queued", async () => {
    const w = world();
    const a = w.own("q", { dispatch: ["question"] });
    await a.start();
    expect(await a.run("status", "q", "--wait")).toStartWith("[q] waiting for an answer");
    const running = [w.own("a", gated), w.own("b", gated), w.own("c", gated)];
    for (const f of running) await f.start();
    for (const f of running) await f.atGate();

    expect(await a.run("steer", "q", "no")).toBe(`[q] message saved; queued: ${QUEUED}`);
    expect(await a.status()).toStartWith("[q] queued");
    let returned = false;
    const reply = a.run("steer", "q", "--wait", "and hurry").then((o) => ((returned = true), o));
    await Bun.sleep(2000);
    expect(returned).toBe(false);
    expect(a.calls().map((c) => c.agent)).toEqual(["dispatcher"]);

    running[0]!.go();
    expect(await reply).toContain("[q] Will do");
    expect(await a.run("status", "q", "--wait")).toStartWith("[q] done");
    expect(w.state("q").messages.map((m: any) => m.words)).toEqual(["no", "and hurry"]);
  });

  test("a feature that pauses after its task keeps its place until it has stopped", async () => {
    const w = world();
    const [a] = await full(w, { dispatch: ["feature"], build: [{ ...done, gate: "g" }] });
    const d = w.own("d", gated);
    await queue(d);
    expect(await a.run("pause", "a")).toBe("[a] pausing after this task.");
    await Bun.sleep(1500);
    await isQueued(d);
    a.go();
    await d.atGate();
    expect(await a.status()).toStartWith("[a] paused by you");
  });
});
