import { afterAll, afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, cpSync, existsSync, readFileSync, rmSync, utimesSync } from "node:fs";
import { delimiter, join } from "node:path";

import type { LiveEvents, Projects, Thread } from "../src/api/types.ts";
import { killTree } from "../src/process.ts";
import { replaceFile } from "../src/state.ts";
import { cleanup, REPO, until as untilIn, world, write } from "./helpers.ts";

setDefaultTimeout(180_000);

const until = <T>(probe: () => T | Promise<T>, ms = 20_000) => untilIn(probe, ms);

type World = ReturnType<typeof world>;
const servers: { stop: () => Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.stop()));
});
afterAll(cleanup);

type Event = { [K in keyof LiveEvents]: { event: K; data: LiveEvents[K] } }[keyof LiveEvents];

/**
 * The server as a process of its own, from a copy of lazyass that has only the test's folders next to it. Its clock is
 * 5 minutes ahead once there is a file "later".
 */
async function serve(w: World, env: Record<string, string> = {}) {
  const clone = join(w.root, "lazyass", "factory");
  for (const part of ["package.json", "src", "agents", "recipes"])
    cpSync(join(REPO, "factory", part), join(clone, part), { recursive: true });
  const later = join(w.root, "later");
  const code = `import { existsSync } from "node:fs";
const now = performance.now.bind(performance);
performance.now = () => now() + (existsSync(${JSON.stringify(later)}) ? 5 * 60_000 : 0);
import { serveApi } from ${JSON.stringify(join(clone, "src", "api", "server.ts"))};
const { url, key } = serveApi({ port: 0 });
console.log(JSON.stringify({ url, key }));`;
  const p = Bun.spawn([process.execPath, "-e", code], {
    cwd: w.root,
    env: { ...w.env, ...env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    windowsHide: true,
  });
  const stop = async () => {
    await killTree(p.pid);
    await p.exited;
  };
  servers.push({ stop });
  const first = await p.stdout.getReader().read();
  const server = JSON.parse(new TextDecoder().decode(first.value)) as { url: string; key: string };
  const headers = { Authorization: `Bearer ${server.key}` };

  /** A listener, which keeps the picture that the page would have. */
  async function listen() {
    const stop = new AbortController();
    const response = await fetch(`${server.url}/v1/events`, { headers, signal: stop.signal });
    const events: Event[] = [];
    const picture = new Map<string, Thread>();
    let comments = 0;
    const isOver = (async () => {
      let text = "";
      const decoder = new TextDecoder();
      for await (const chunk of response.body!) {
        text += decoder.decode(chunk, { stream: true });
        const blocks = text.split("\n\n");
        text = blocks.pop()!;
        for (const block of blocks) {
          const [, event, data = ""] = /^event: (\w+)\ndata: (.*)$/.exec(block) ?? [];
          if (event === undefined) {
            comments++;
            continue;
          }
          const e = { event, data: JSON.parse(data) } as Event;
          events.push(e);
          if (e.event === "threads") {
            picture.clear();
            for (const t of e.data.threads) picture.set(t.name, t);
          } else if (e.event === "thread") picture.set(e.data.name, e.data);
          else picture.delete(e.data.name);
        }
      }
    })().catch(() => {});
    return {
      response,
      events,
      picture,
      comments: () => comments,
      first: () => until(() => events.length > 0),
      leave: async () => (stop.abort(), await isOver),
    };
  }
  const get = async <T>(path: string) => (await (await fetch(server.url + path, { headers })).json()) as T;
  return { ...server, get, listen, later: () => write(w.root, { later: "" }) };
}

const pr = (w: World, more: object) =>
  write(w.scenario, { "pr.json": JSON.stringify({ headRefOid: "a".repeat(40), ...more }) });
const asked = (w: World) => w.gh().filter((c) => c.args.includes("state,headRefOid")).length;

/** Threads made from the state of a real one, without a run. */
function copyOf(w: World, name: string, more: object = {}) {
  write(w.home, { [`features/${name}/state.json`]: JSON.stringify({ ...w.state(), name, ...more }) });
}

test("a change made with the command reaches every listener within 2 seconds", async () => {
  const w = world({ scenario: { dispatch: ["question"] } });
  const api = await serve(w);
  const [one, two] = await Promise.all([api.listen(), api.listen()]);
  expect(one.response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
  expect(one.response.headers.get("cache-control")).toBe("no-store");
  await Promise.all([one.first(), two.first()]);
  expect(one.events).toEqual([{ event: "threads", data: { threads: [] } }]);

  await w.feature();
  await until(() => one.picture.get("feat")?.status === "waiting", 2000);
  const sent = one.events.length;
  expect((await w.cli(["cancel", "feat"])).code).toBe(0);
  await until(() => [one, two].every((l) => l.picture.get("feat")?.status === "cancelled"), 2000);
  expect(one.picture.get("feat")).toEqual(await api.get<Thread>("/v1/threads/feat"));
  expect(one.events.slice(sent).every((e) => e.event === "thread")).toBe(true);

  // Nothing more comes while nothing in the view changes, whatever happens to the files. Its time is in the view:
  // a whole second, because Windows keeps parts of a millisecond that can't be set again.
  const file = join(w.home, "features", "feat", "state.json");
  const time = new Date("2026-12-01T10:00:00Z");
  utimesSync(file, time, time);
  await until(() => one.picture.get("feat")?.updatedAt === time.getTime());
  const quiet = one.events.length;
  write(w.home, { "features/feat/next.json": JSON.stringify({ ...w.state(), lastFailure: "CHECK SAYS: no" }) });
  utimesSync(join(w.home, "features", "feat", "next.json"), time, time);
  replaceFile(join(w.home, "features", "feat", "next.json"), file); // at once: no look sees another time
  expect(w.state().lastFailure).toBe("CHECK SAYS: no");
  await Bun.sleep(2500);
  expect(one.events.length).toBe(quiet);
});

test("a listener that reconnects has the full current picture, and one that stays hears what was removed", async () => {
  const w = world({ scenario: { dispatch: ["question"] } });
  await w.feature();
  copyOf(w, "gone");
  const api = await serve(w);
  const [stays, leaves] = await Promise.all([api.listen(), api.listen()]);
  await Promise.all([stays.first(), leaves.first()]);
  expect([...leaves.picture.keys()]).toEqual(["feat", "gone"]);
  await leaves.leave();

  rmSync(join(w.home, "features", "gone"), { recursive: true });
  copyOf(w, "new");
  await until(() => stays.picture.has("new") && !stays.picture.has("gone"), 2500);
  expect(stays.events).toContainEqual({ event: "removed", data: { name: "gone" } });
  const back = await api.listen();
  await back.first();
  expect(back.events[0]?.event).toBe("threads");
  expect([...back.picture.keys()]).toEqual(["feat", "new"]);

  // One that can't be read is gone too, until it can be read again.
  const good = readFileSync(join(w.home, "features", "new", "state.json"), "utf8");
  write(w.home, { "features/new/state.json": "{" });
  await until(() => !back.picture.has("new"), 5000);
  write(w.home, { "features/new/state.json": good });
  await until(() => back.picture.has("new"), 5000);
});

test("a merged pull request is shown with its time, and never asked about again", async () => {
  const w = world();
  await w.feature();
  copyOf(w, "waits", { status: "waiting", question: "Which?" });
  pr(w, { state: "OPEN", mergedAt: null });
  const saved = readFileSync(join(w.home, "features", "feat", "state.json"), "utf8");
  const api = await serve(w);
  const one = await api.listen();
  await until(() => one.picture.get("feat")?.pullRequest === "open");
  expect(one.picture.get("feat")?.mergedAt).toBeUndefined();
  expect(asked(w)).toBe(1); // only about the one that is done

  pr(w, { state: "MERGED", mergedAt: "2026-12-01T10:00:00Z" });
  const two = await api.listen(); // who connects gets GitHub asked
  await until(() => [one, two].every((l) => l.picture.get("feat")?.pullRequest === "merged"));
  expect(one.picture.get("feat")?.mergedAt).toBe(Date.UTC(2026, 11, 1, 10));
  expect((await api.get<Thread>("/v1/threads/feat")).pullRequest).toBe("merged");
  expect(readFileSync(join(w.home, "features", "feat", "state.json"), "utf8")).toBe(saved);

  pr(w, { state: "OPEN" });
  const calls = asked(w);
  const three = await api.listen();
  await three.first();
  await Bun.sleep(2500);
  expect(asked(w)).toBe(calls);
  expect(three.picture.get("feat")?.pullRequest).toBe("merged");
});

test("GitHub is asked at once about a thread that ends while somebody looks, and only once", async () => {
  const w = world({ scenario: { build: [{ gate: "g", write: { "feature.txt": "done" }, commit: true }] } });
  pr(w, { state: "OPEN" });
  await w.cli(["start", "--name", "feat", "add the feature"]);
  await w.atGate("g");
  const api = await serve(w);
  const one = await api.listen();
  await until(() => one.picture.get("feat")?.status === "running");
  expect(asked(w)).toBe(0);
  w.go("g");
  await until(() => one.picture.get("feat")?.pullRequest === "open");
  await Bun.sleep(2500);
  expect(asked(w)).toBe(1);
});

test("GitHub is asked again after 5 minutes, and after a merge only for its time", async () => {
  const w = world();
  await w.feature();
  pr(w, { state: "MERGED", mergedAt: "2026-12-01T10:00:00Z" });
  write(w.scenario, { "gh-time-fails": "" });
  const api = await serve(w);
  const one = await api.listen();
  await until(() => one.picture.get("feat")?.pullRequest === "merged");
  await Bun.sleep(2500);
  expect(one.picture.get("feat")?.mergedAt).toBeUndefined();
  expect(asked(w)).toBe(1);

  rmSync(join(w.scenario, "gh-time-fails"));
  api.later();
  await until(() => one.picture.get("feat")?.mergedAt === Date.UTC(2026, 11, 1, 10));
  expect(asked(w)).toBe(1);
});

test("a look without a change starts no git, and new overlaps are still seen", async () => {
  const w = world({ scenario: { dispatch: ["question"] } });
  await w.feature();
  const plan = (file: string) => ({ text: `## Files\n- ${file}\n`, tasks: ["Do it"] });
  copyOf(w, "one", { plan: plan("a.ts") });
  copyOf(w, "two", { plan: plan("b.ts") });
  const trace = join(w.root, "git-trace");
  const api = await serve(w, { GIT_TRACE: trace });
  const one = await api.listen();
  await one.first();
  const gits = () => readFileSync(trace, "utf8").split("\n").length;
  await Bun.sleep(1500);
  const before = gits();
  await Bun.sleep(3000);
  expect(gits()).toBe(before);

  copyOf(w, "two", { plan: plan("a.ts") });
  await until(() => one.picture.get("one")?.overlaps.some((o) => o.thread === "two"));
  expect(gits()).toBeGreaterThan(before);
  await Bun.sleep(1500);
  const after = gits();
  api.later();
  await until(() => gits() > after); // a commit alone changes no state
});

test("a listener that doesn't read is dropped, and one that is only slow is not", async () => {
  const w = world({ scenario: { dispatch: ["question"] } });
  await w.feature();
  const MB = 1024 * 1024;
  const change = (n: number) => copyOf(w, "big", { request: `${n} ${"x".repeat(5 * MB)}` });
  change(0);
  copyOf(w, "other", { request: "x".repeat(5 * MB) });
  const api = await serve(w);
  const reads = await api.listen();
  await reads.first();
  const changed = async (n: number) => {
    change(n);
    await until(() => reads.picture.get("big")?.request.startsWith(`${n} `), 5000);
  };

  let [got, isClosed] = [0, false];
  const { hostname, port, host } = new URL(api.url);
  const socket = await Bun.connect({
    hostname,
    port: Number(port),
    socket: { data: (_, data) => void (got += data.length), close: () => void (isClosed = true) },
  });
  socket.pause();
  socket.write(`GET /v1/events HTTP/1.1\r\nHost: ${host}\r\nAuthorization: Bearer ${api.key}\r\n\r\n`);
  // Its first picture is larger than what may wait besides, and a change comes before it has read any of it.
  await changed(1);
  await changed(2);
  socket.resume();
  await until(() => got > 15 * MB);
  await Bun.sleep(1500);
  expect(isClosed).toBe(false);

  socket.pause();
  for (let n = 3; n < 11; n++) await changed(n);
  got = 0;
  socket.resume();
  await until(() => isClosed);
  expect(got).toBeLessThan(35 * MB); // of 40
  expect(reads.picture.get("big")?.request).toStartWith("10 ");
});

test("without a connection to GitHub the rest works, and the last answer stays", async () => {
  const w = world();
  await w.feature();
  pr(w, { state: "CLOSED" });
  const api = await serve(w);
  const one = await api.listen();
  await until(() => one.picture.get("feat")?.pullRequest === "closed");

  write(w.scenario, { "gh-fails": "" });
  const calls = asked(w);
  const two = await api.listen();
  await until(() => asked(w) > calls);
  copyOf(w, "new", { status: "waiting", question: "Which?", prUrl: undefined });
  await until(() => two.picture.has("new"), 2500);
  expect(two.picture.get("feat")?.pullRequest).toBe("closed");

  // Closed is not final.
  rmSync(join(w.scenario, "gh-fails"));
  pr(w, { state: "OPEN" });
  await api.listen();
  await until(() => two.picture.get("feat")?.pullRequest === "open");
});

test("with no listener nothing is read and GitHub is not asked", async () => {
  const w = world();
  await w.feature();
  pr(w, { state: "OPEN" });
  const api = await serve(w);
  /** As a reboot leaves it. Each look at the files would give it a process again. */
  const lost = () =>
    copyOf(w, "lost", { status: "queued", queuedAt: 1, spawnedAt: 0, pid: undefined, prUrl: undefined });
  const isFound = () => existsSync(join(w.home, "features", "lost", "launched"));
  lost();
  await Bun.sleep(2500);
  expect(isFound()).toBe(false);
  expect(asked(w)).toBe(0);

  const one = await api.listen();
  await until(isFound, 10_000);
  await until(() => one.picture.get("feat")?.pullRequest === "open");
  await until(() => w.state("lost").status !== "queued", 20_000); // its new process has looked at it
  await one.leave();
  await Bun.sleep(2500); // the look that was going on ends
  rmSync(join(w.home, "features", "lost", "launched"));
  lost();
  const calls = asked(w);
  await Bun.sleep(2500);
  expect(isFound()).toBe(false);
  expect(asked(w)).toBe(calls);
});

test("a listener hears something at least every 20 seconds", async () => {
  const api = await serve(world());
  const one = await api.listen();
  await one.first();
  await until(() => one.comments() > 0, 20_000); // by itself Bun ends the request after 10
  expect(one.events).toHaveLength(1);
});

test("only who has the key can listen", async () => {
  const api = await serve(world());
  expect((await fetch(`${api.url}/v1/events`)).status).toBe(401);
});

const gated = { gate: "g", write: { "feature.txt": "done" }, commit: true };

test("resuming a run that never came up launches one process", async () => {
  const w = world({ scenario: { build: [gated, gated] } });
  await w.cli(["start", "--name", "feat", "add it"]);
  await w.atGate("g");
  await w.cli(["pause", "feat", "--now"]);
  rmSync(join(w.home, "features", "feat", "run.log"));
  copyOf(w, "feat", { status: "running", pid: undefined, spawnedAt: 0 });
  rmSync(join(w.scenario, "at-g"));
  expect((await w.cli(["resume", "feat"])).out).toBe("[feat] resumed.");
  await w.atGate("g");
  await Bun.sleep(4000); // a second process gives up after 3
  expect(readFileSync(join(w.home, "features", "feat", "run.log"), "utf8")).not.toContain("is already running");
  w.go("g");
  expect((await w.cli(["status", "feat", "--wait"])).out).toStartWith("[feat] done");
});

test("resuming a run that never came up queues it when all places are taken", async () => {
  const w = world({ scenario: { build: [gated, gated] } });
  write(w.home, { "config.toml": "features = 1" });
  const other = w.own("other", { build: [gated] });
  await w.cli(["start", "--name", "feat", "add it"]);
  await w.atGate("g");
  await w.cli(["pause", "feat", "--now"]);
  await other.start();
  await other.atGate();
  rmSync(join(w.home, "features", "feat", "run.log"));
  rmSync(join(w.scenario, "at-g"));
  copyOf(w, "feat", { status: "running", pid: undefined, spawnedAt: 0 });
  expect((await w.cli(["resume", "feat"])).out).toStartWith("[feat] queued: 1 feature");
  expect(w.state().status).toBe("queued");
  await other.run("cancel", "other");
  await w.atGate("g"); // it starts by itself
  await Bun.sleep(4000);
  expect(readFileSync(join(w.home, "features", "feat", "run.log"), "utf8")).not.toContain("is already running");
  w.go("g");
  expect((await w.cli(["status", "feat", "--wait"])).out).toStartWith("[feat] done");
});

test.skipIf(process.platform === "win32")("a project that can't be checked is listed with a problem", async () => {
  const w = world();
  await w.feature();
  // A `gh` that is found but can't be started.
  const bin = join(w.root, "broken");
  write(bin, { gh: "#!/no/such/program\n" });
  chmodSync(join(bin, "gh"), 0o755);
  const api = await serve(w, { PATH: bin + delimiter + w.env.PATH });
  const { projects } = await api.get<Projects>("/v1/projects");
  const own = projects.find((p) => p.name === "project");
  expect(own?.problem).toStartWith("This project could not be checked.");
  expect(JSON.stringify(projects)).not.toContain("no/such");
});
