// Three features run at a time, or as many as config.toml says; the others wait in a queue.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { killTree } from "../src/process.ts";
import { cleanup, sh, until, world } from "./helpers.ts";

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

/** A first Builder that only stands at gate "x", to be paused there; the next one does the work. */
const interrupted = (then: object = done) => ({ build: [{ gate: "x" }, then] });

async function paused(f: Feature) {
  await f.start();
  await f.atGate("x");
  expect(await f.run("pause", f.name, "--now")).toStartWith(`[${f.name}] paused.`);
}

/** As after a reboot: queued, and no process waits for it. */
function lose(w: World, f: Feature, queuedAt = Date.now()) {
  const state = { ...w.state(f.name), status: "queued", queuedAt, spawnedAt: 0, pid: undefined };
  writeFileSync(join(w.home, "features", f.name, "state.json"), JSON.stringify(state));
}

const configure = (w: World, text: string) => writeFileSync(join(w.home, "config.toml"), text);

describe.concurrent("queue", () => {
  test("config.toml sets the number, and a change counts while a feature waits", async () => {
    const w = world();
    const queued = "1 feature runs at a time. It starts by itself when a place is free.";
    configure(w, "features = 1\n");
    const [a, b, c] = [w.own("a", gated), w.own("b", gated), w.own("c", gated)];
    await a.start();
    await a.atGate();
    expect(await b.start()).toBe(`[b] queued in ${w.state("a").project}: ${queued}`);
    expect(await b.status()).toStartWith(`[b] queued: ${queued}`);

    configure(w, "features = 2\n");
    await b.atGate(); // without any command

    configure(w, "features = 1\n");
    expect(await c.start()).toStartWith("[c] queued");
    a.go();
    expect(await a.run("status", "a", "--wait")).toStartWith("[a] done");
    await Bun.sleep(1500);
    expect(w.state("b").status).toBe("running");
    expect(c.calls()).toEqual([]);
    b.go();
    await c.atGate();
  });

  test("a wrong config.toml is refused by start, which leaves nothing behind", async () => {
    const w = world();
    const wrong = [
      ["features = 0", '"features" must be a whole number'],
      ["features = -1", '"features" must be a whole number'],
      ["features = 2.5", '"features" must be a whole number'],
      ['features = "5"', '"features" must be a whole number'],
      ["places = 5", 'unknown key "places"'],
      ["features =", "not valid TOML"],
    ] as const;
    for (const [text, why] of wrong) {
      configure(w, text);
      const r = await w.cli(["start", "--name", "feat", "add the feature"]);
      expect(r.code).not.toBe(0);
      expect(r.err).toContain("config.toml: ");
      expect(r.err).toContain(why);
      expect(r.err).toContain("Example: features = 5");
    }
    expect(existsSync(join(w.home, "features", "feat"))).toBe(false);
    expect(existsSync(w.worktree())).toBe(false);
    expect(sh(w.project, "git", "branch", "--list", "lazyass/feat")).toBe("");

    configure(w, "# nothing set\n");
    expect(await w.feature()).toStartWith("[feat] done");
  });

  test("with a wrong config.toml a queued feature waits until it is right", async () => {
    const w = world();
    const q = w.own("q", { dispatch: ["question"] });
    await q.start();
    expect(await q.run("status", "q", "--wait")).toStartWith("[q] waiting for an answer");
    configure(w, "features = 1\n");
    const [a, d, e] = [w.own("a", gated), w.own("d", gated), w.own("e", gated)];
    await a.start();
    await a.atGate();
    await queue(d, e);
    const { queuedAt } = w.state("d");

    configure(w, "features = 0\n");
    a.go();
    expect(await a.run("status", "a", "--wait")).toStartWith("[a] done");
    await Bun.sleep(1500);
    expect(await d.status()).toStartWith("[d] queued: It starts once this is fixed: ");
    const list = await d.run("status");
    expect(list).toContain("[a] done");
    expect(list).toContain('config.toml: "features" must be a whole number');
    expect(w.state("d").queuedAt).toBe(queuedAt);
    expect(d.calls()).toEqual([]);

    expect(await e.run("pause", "e")).toStartWith("[e] paused.");
    expect(await e.run("resume", "e")).toBe("");
    expect(w.state("e").status).toBe("paused");
    expect(await q.run("steer", "q", "no")).toBe("");
    expect(w.state("q").status).toBe("waiting");
    expect(w.state("q").messages ?? []).toEqual([]);
    expect(await e.run("cancel", "e")).toStartWith("[e] cancelled.");

    configure(w, "features = 1\n");
    await d.atGate(); // without any command
  });

  test("a killed run frees its place, and resume then queues it", async () => {
    const w = world();
    const [a] = await full(w);
    const [d, e] = [w.own("d", gated), w.own("e", gated)];
    await queue(d, e);

    await killTree(w.state("a").pid);
    await d.atGate(); // without any command
    await isQueued(e);
    expect(await a.status()).toStartWith("[a] dead");
    expect(await a.run("resume", "a")).toBe(`[a] queued: ${QUEUED}`);
    expect(w.state("a").queuedAt).toBeGreaterThan(w.state("e").queuedAt);
  });

  test("a queued feature that lost its process is passed, and the next command brings it back", async () => {
    const w = world();
    const d = w.own("d", interrupted());
    await paused(d);
    const [a, b] = await full(w);
    const f = w.own("f", gated);
    await queue(f);
    lose(w, d, 1); // ahead of `f`

    a.go();
    await f.atGate();
    expect(w.state("d").status).toBe("queued");
    expect(await d.run("status")).toContain(`[d] queued: ${QUEUED}`);
    expect(w.state("d").queuedAt).toBe(1);
    expect(w.state("d").pid).toBeUndefined();
    b.go();
    await until(() => w.state("d").status === "done", 150_000);
  });

  test("update brings its own queued feature back, in its old position", async () => {
    const w = world();
    const d = w.own("d", interrupted({ ...done, gate: "g" }));
    await paused(d);
    const [a] = await full(w);
    const f = w.own("f", gated);
    await queue(f);
    lose(w, d, 1); // ahead of `f`

    // The first command: any other one would bring `d` back too.
    expect(await d.run("update", "d")).toBe("[d] is queued: a run looks at main itself before its pull request.");
    expect(w.state("d").queuedAt).toBe(1);
    expect(w.state("d").spawnedAt).toBeGreaterThan(0);
    a.go();
    await d.atGate();
    await isQueued(f);
  });

  test("update starts no second process for a queued feature that has one", async () => {
    const w = world();
    const [a] = await full(w);
    const d = w.own("d");
    await queue(d);
    const dir = join(w.home, "features", "d");
    await until(() => existsSync(join(dir, "waiter.db")), 150_000);
    // Only the process itself makes it alive now. It reads the state all the time, so the file is swapped in whole.
    writeFileSync(join(dir, "state.tmp"), JSON.stringify({ ...w.state("d"), spawnedAt: 0 }));
    // Windows refuses the rename while the process has the file open, so it is tried again.
    await until(() => {
      try {
        renameSync(join(dir, "state.tmp"), join(dir, "state.json"));
        return true;
      } catch {
        return false;
      }
    });
    const before = w.state("d");

    expect(await d.run("update", "d")).toStartWith("[d] is queued: ");
    expect(w.state("d")).toEqual(before);
    a.go();
    expect(await d.run("status", "d", "--wait")).toStartWith("[d] done");
    expect(d.calls().map((c) => c.agent)).toEqual(["dispatcher", "builder"]);
  });

  test("status --wait and steer --wait bring a lost feature back", async () => {
    const w = world();
    // The same for both: what a command brings back runs with that command's agents, and either may bring back e.
    const agents = { ...interrupted(), reply: ["answer: Soon."] };
    const [d, e] = [w.own("d", agents), w.own("e", agents)];
    await paused(d);
    await paused(e);
    const running = await full(w);
    lose(w, d);
    const ended = d.run("status", "d", "--wait");
    await until(() => w.state("d").spawnedAt > 0, 150_000);
    lose(w, e);
    const reply = e.run("steer", "e", "--wait", "how long?");
    await until(() => w.state("e").spawnedAt > 0, 150_000);
    for (const r of running) r.go();
    expect(await ended).toStartWith("[d] done");
    expect(await reply).toEndWith("\n[e] Soon.");
  });

  test("features started and resumed at the same moment never run more than three at a time", async () => {
    const w = world();
    const again = interrupted({ ...done, gate: "g" });
    const [a, b] = [w.own("a", again), w.own("b", again)];
    await paused(a);
    await paused(b);
    const all = [a, b, w.own("c", gated), w.own("d", gated), w.own("e", gated)];
    const said = await Promise.all(all.map((f, i) => (i < 2 ? f.run("resume", f.name) : f.start())));
    expect(said.filter((o) => o.includes("queued"))).toHaveLength(2);

    const open = new Set<Feature>();
    const atGates = () => all.filter((f) => !open.has(f) && f.isAtGate());
    for (let left = all.length; left > 0; left--) {
      const places = Math.min(3, left);
      await until(() => atGates().length >= places, 150_000);
      await Bun.sleep(1000); // time for one too many to show up
      expect(atGates()).toHaveLength(places);
      expect(all.filter((f) => w.state(f.name).status === "running").length).toBeLessThanOrEqual(3);
      const next = atGates()[0]!;
      next.go();
      open.add(next);
    }
    for (const f of all) expect(await f.run("status", f.name, "--wait")).toStartWith(`[${f.name}] done`);
  });

  test("resume several times at the same moment queues a feature once", async () => {
    const w = world();
    const d = w.own("d", interrupted());
    await paused(d);
    const running = await full(w);

    const said = await Promise.all([1, 2, 3, 4].map(() => d.run("resume", "d")));
    const already = `[d] is already queued: ${QUEUED}`;
    expect(said.sort()).toEqual([already, already, already, `[d] queued: ${QUEUED}`]);
    for (const r of running) r.go();
    expect(await d.run("status", "d", "--wait")).toStartWith("[d] done");
    expect(d.calls().map((c) => c.agent)).toEqual(["dispatcher", "builder", "builder"]);
  });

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
