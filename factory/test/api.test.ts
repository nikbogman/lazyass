import { afterAll, afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";

import { serveApi } from "../src/api/server.ts";
import type { Info, Thread, Threads } from "../src/api/types.ts";
import { cleanup, until, world, write } from "./helpers.ts";

setDefaultTimeout(180_000);

const before = process.env.LAZYASS_HOME;
const servers: ReturnType<typeof serveApi>[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.stop()));
});
afterAll(() => {
  if (before === undefined) delete process.env.LAZYASS_HOME;
  else process.env.LAZYASS_HOME = before;
  cleanup();
});

/** The server on a world's threads. One world at a time: it reads LAZYASS_HOME on each request. */
function serve(w: { home: string }, page?: Parameters<typeof serveApi>[0]["page"]) {
  process.env.LAZYASS_HOME = w.home;
  const server = serveApi({ port: 0, page });
  servers.push(server);
  const get = (path: string, headers: Record<string, string> = { Authorization: `Bearer ${server.key}` }) =>
    fetch(server.url + path, { headers, redirect: "manual" });
  return {
    ...server,
    port: Number(new URL(server.url).port),
    get,
    thread: async (name = "feat") => (await (await get(`/v1/threads/${name}`)).json()) as Thread,
    threads: async () => ((await (await get("/v1/threads")).json()) as Threads).threads,
    info: async () => (await (await get("/v1/info")).json()) as Info,
  };
}

/** A request as it is written, because `fetch` tidies up paths and sets `Host` itself. */
async function raw(port: number, lines: string[]): Promise<string> {
  let text = "";
  const { promise, resolve } = Promise.withResolvers<void>();
  const socket = await Bun.connect({
    hostname: "127.0.0.1",
    port,
    socket: { data: (_, data) => void (text += data.toString()), close: () => resolve() },
  });
  socket.write([...lines, "Connection: close", "", ""].join("\r\n"));
  await promise;
  return text;
}

test("a thread that runs, pauses, is queued, stops unexpectedly and is cancelled", async () => {
  const w = world();
  write(w.home, { "config.toml": "features = 1" });
  const gated = { build: [{ gate: "g", write: { "feature.txt": "done" }, commit: true }] };
  const [one, two] = [w.own("one", gated), w.own("two", gated)];
  const api = serve(w);
  expect(await api.threads()).toEqual([]);

  await one.start();
  await one.atGate();
  await two.start();
  expect(await api.thread("one")).toMatchObject({
    name: "one",
    title: "one",
    project: "project",
    request: "add the feature",
    status: "running",
    step: "build, attempt 1",
    agent: "builder",
    actions: ["message", "pause", "cancel"],
    goal: "Add the feature",
    assumptions: [],
    recipe: "quick",
    tasks: [],
    documents: ["spec.md"],
    screenshots: [],
    runs: [{ agent: "dispatcher", step: "dispatch", model: "fake", costUsd: 0, ok: true }],
  });
  expect(await api.thread("two")).toMatchObject({
    status: "queued",
    actions: ["message", "pause", "cancel"],
    runs: [],
  });
  expect((await api.threads()).map((t) => [t.name, t.status])).toEqual([
    ["one", "running"],
    ["two", "queued"],
  ]);

  await one.run("pause", "one");
  expect((await api.thread("one")).actions).toEqual(["message", "resume", "cancel"]); // it pauses after this task
  await two.run("cancel", "two");
  expect(await api.thread("two")).toMatchObject({ status: "cancelled", actions: [] });
  one.go();
  await until(async () => (await api.thread("one")).status === "paused");
  await one.run("steer", "one", "make it blue");
  const paused = await api.thread("one");
  expect(paused).toMatchObject({ actions: ["message", "resume", "cancel"], messages: [{ text: "make it blue" }] });
  expect(paused.agent).toBeUndefined();
  expect(paused.messages[0]?.reply).toBeUndefined();

  // A run that is gone: its pid belongs to no process, and nobody holds the lock.
  const state = { ...w.state("one"), status: "running", pid: 999_999_999 };
  write(join(w.home, "features", "one"), { "state.json": JSON.stringify(state) });
  const stopped = await api.thread("one");
  expect(stopped).toMatchObject({ status: "stopped", actions: ["message", "resume", "cancel"] });
  expect(stopped.agent).toBeUndefined();
});

test("a thread that asks, and is done after the answer", async () => {
  const w = world({ scenario: { dispatch: ["question"] } });
  await w.feature();
  const api = serve(w);
  expect(await api.thread()).toMatchObject({
    status: "waiting",
    question: { text: "Delete the old scores too? Recommended: no", options: [] },
    actions: ["message", "cancel"],
    documents: [],
  });
  await w.cli(["steer", "feat", "no, keep them"]);
  await w.cli(["status", "feat", "--wait"]);
  const done = await api.thread();
  expect(done).toMatchObject({
    status: "done",
    actions: ["update", "cancel"],
    messages: [{ text: "no, keep them", reply: "Will do: the new way" }],
  });
  expect(done.question).toBeUndefined();
  expect(done.prUrl).toStartWith("https://");
  expect(done.updatedAt).toBeGreaterThan(Date.now() - 60_000);
  const spec = await api.get("/v1/threads/feat/documents/spec.md");
  expect(spec.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
  expect(await spec.text()).toContain("## Goal\nThe new way");
});

test("a stuck thread says why, and nothing holds what the failed check said", async () => {
  const wrong = { write: { "feature.txt": "wrong" }, commit: true };
  const w = world({ scenario: { dispatch: ["feature"], build: [wrong, wrong, wrong] } });
  await w.feature();
  expect(w.state().lastFailure).toContain("CHECK SAYS");
  expect(w.state().reason).toContain("CHECK SAYS");

  const api = serve(w);
  const stuck = await api.thread();
  expect(stuck).toMatchObject({
    status: "stuck",
    reason: "Checks still fail after 3 attempts (task 1/2).",
    actions: ["cancel"],
    tasks: [
      { title: "Write the feature", done: false },
      { title: "Add the second part", done: false },
    ],
    documents: ["spec.md", "plan.md"],
  });
  const paths = ["/v1/info", "/v1/threads", "/v1/threads/feat"];
  for (const file of stuck.documents) paths.push(`/v1/threads/feat/documents/${file}`);
  for (const path of paths) {
    const answer = await api.get(path);
    expect(answer.status).toBe(200);
    const text = await answer.text();
    expect(text).not.toContain("CHECK SAYS");
    expect(text).not.toContain(JSON.stringify(w.worktree()).slice(1, -1));
    expect(text).not.toContain("exited with");
  }

  // Its draft could not be opened either: that comes after the check's output, and a resume tries it again.
  const { blocked } = w.state();
  const reason = `${blocked}\nHandover failed: no connection\nThe work is on branch lazyass/feat.`;
  write(join(w.home, "features", "feat"), { "state.json": JSON.stringify({ ...w.state(), reason, prUrl: undefined }) });
  expect(await api.thread()).toMatchObject({
    reason: "Checks still fail after 3 attempts (task 1/2).",
    notes: ["Handover failed: no connection"],
    actions: ["resume", "cancel"],
  });
});

test("pictures and documents come from the thread's own list only", async () => {
  const w = world();
  await w.feature();
  const dir = join(w.home, "features", "feat");
  const state = {
    ...w.state(),
    app: {
      sha: "1",
      passed: true,
      report: { tried: "- Opened the list.\n- Opened\n  a film.", broken: "", untested: "" },
    },
    reviews: [[{ id: "N1", blocking: false, title: "a name", body: "It could be clearer." }]],
  };
  write(dir, { "state.json": JSON.stringify(state), "screenshots/list.png": "PNG", "screenshots/other.html": "no" });
  const api = serve(w);
  expect(await api.thread()).toMatchObject({
    screenshots: ["list.png"],
    documents: ["spec.md", "findings.md"],
    tried: ["Opened the list.", "Opened\n  a film."],
  });
  const picture = await api.get("/v1/threads/feat/screenshots/list.png");
  expect([picture.headers.get("content-type"), await picture.text()]).toEqual(["image/png", "PNG"]);
  expect(await (await api.get("/v1/threads/feat/documents/findings.md")).text()).toContain("It could be clearer.");

  const auth = `Authorization: Bearer ${api.key}`;
  for (const kind of ["documents", "screenshots"])
    for (const file of [
      "../state.json",
      "..%2fstate.json",
      "..%2Fstate.json",
      "%2e%2e%2fstate.json",
      "%2e%2e/state.json",
      "..%5cstate.json",
      "..\\state.json",
      "%252e%252e%252fstate.json",
      "%",
      "other.html",
      "state.json",
      "",
    ]) {
      const path = `/v1/threads/feat/${kind}/${file}`;
      const answer = await raw(api.port, [`GET ${path} HTTP/1.1`, `Host: 127.0.0.1:${api.port}`, auth]);
      expect(answer).toStartWith("HTTP/1.1 404");
      expect(answer).not.toContain("baseSha");
    }
  expect((await api.get("/v1/threads/..%2f..%2fhome")).status).toBe(400);
  expect((await api.get("/v1/threads/nobody")).status).toBe(404);
});

test("info says what can be chosen and what is wrong", async () => {
  const w = world();
  write(w.home, { "features/broken/state.json": "{", "config.toml": "features = 5" });
  const api = serve(w);
  expect(await api.info()).toEqual({
    version: expect.any(String),
    recipes: ["quick", "bugfix", "cleanup", "feature"],
    levels: ["standard", "strong", "max"],
    threads: 5,
    damaged: ["broken"],
  });
  expect(await api.threads()).toEqual([]);
  write(w.home, { "config.toml": "features = 0" });
  const wrong = await api.info();
  expect(wrong.threads).toBeUndefined();
  expect(wrong.settingsProblem).toContain("must be a whole number of 1 or more");
});

test("only the key opens anything, the page included", async () => {
  const w = world();
  const api = serve(w, () => new Response("the page"));
  const wrong = "0".repeat(64);
  const cookie = `lazyass-${api.port}`;
  for (const path of ["/", "/v1/info", "/v1/threads", "/v1/threads/feat/screenshots/list.png", "/nothing"])
    for (const headers of [
      {},
      { Authorization: `Bearer ${wrong}` },
      { Authorization: "Bearer x" },
      { Authorization: api.key },
      { Cookie: `${cookie}=${wrong}` },
      { Cookie: `other=${api.key}` },
    ] as Record<string, string>[])
      expect((await api.get(path, headers)).status).toBe(401);
  expect((await api.get(`/?key=${wrong}`, {})).status).toBe(401);
  expect((await api.get(`/v1/info?key=${api.key}`, {})).status).toBe(401);

  const link = await api.get(`/?key=${api.key}&thread=feat`, {});
  expect([link.status, link.headers.get("location")]).toEqual([303, "/?thread=feat"]);
  const set = link.headers.get("set-cookie")!;
  expect(set).toContain("HttpOnly");
  expect(set).toContain("SameSite=Strict");
  const page = await api.get("/", { Cookie: `a=b; ${set.split(";")[0]}` });
  expect([page.status, await page.text()]).toEqual([200, "the page"]);

  // Refusals carry these too.
  for (const r of [page, link, await api.get("/v1/info"), await api.get("/v1/info", {})]) {
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    const policy = r.headers.get("content-security-policy")!;
    expect(policy).toStartWith(
      "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'",
    );
    expect(policy).not.toContain("unsafe");
  }
});

test("a foreign Host or Origin is refused, with the right key too", async () => {
  const w = world();
  const api = serve(w);
  const status = async (host: string, ...more: string[]) => {
    const lines = ["GET /v1/info HTTP/1.1", `Host: ${host}`, `Authorization: Bearer ${api.key}`, ...more];
    return Number((await raw(api.port, lines)).split(" ")[1]);
  };
  const own = [`127.0.0.1:${api.port}`, `localhost:${api.port}`] as const;
  for (const host of own) {
    expect(await status(host)).toBe(200);
    expect(await status(host, `Origin: http://${host}`)).toBe(200);
  }
  for (const host of ["evil.example", `evil.example:${api.port}`, "127.0.0.1", `127.0.0.1:${api.port + 1}`])
    expect(await status(host)).toBe(403);
  for (const origin of ["https://evil.example", "null", `https://${own[0]}`, `http://${own[1]}`, "http://127.0.0.1:1"])
    expect(await status(own[0], `Origin: ${origin}`)).toBe(403);
});

test("the key is made once, and only the user can read it", () => {
  const w = world();
  const [first, second] = [serve(w), serve(w)];
  expect(first.key).toMatch(/^[0-9a-f]{64}$/);
  expect(second.key).toBe(first.key);
  expect(serve(world()).key).not.toBe(first.key);
  const file = join(w.home, "key");
  expect(readFileSync(file, "utf8")).toBe(first.key);
  if (process.platform === "win32") {
    // One line per user or group that has any access, and nothing inherited.
    const out = Bun.spawnSync(["icacls", file], { windowsHide: true }).stdout.toString();
    expect(out.match(/:\([^\r\n]+/g)).toEqual([":(F)"]);
  } else expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(existsSync(`${file}.${process.pid}.tmp`)).toBe(false);
});

test("it listens on 127.0.0.1 only", async () => {
  const api = serve(world());
  const reaches = async (hostname: string) => {
    const socket = { data() {} };
    const connected = Bun.connect({ hostname, port: api.port, socket }).then((s) => (s.end(), true));
    return Promise.race([connected.catch(() => false), Bun.sleep(3000).then(() => false)]);
  };
  expect(await reaches("127.0.0.1")).toBe(true);
  // 127.0.0.2 is this machine too, and a server on all addresses would answer there.
  const others = Object.values(networkInterfaces()).flatMap((all) => (all ?? []).map((a) => a.address));
  for (const address of new Set(["127.0.0.2", ...others.filter((a) => a !== "127.0.0.1" && !a.startsWith("fe80:"))]))
    expect([address, await reaches(address)]).toEqual([address, false]);
});
