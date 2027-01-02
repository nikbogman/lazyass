import { afterAll, afterEach, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  closeSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";

import { maskWorktrees } from "../src/api/mask.ts";
import type { ApiError, Changed, Cleaned, Info, Project, Projects, Thread, Threads } from "../src/api/types.ts";
import { lockFile } from "../src/lock.ts";
import { killTree } from "../src/process.ts";
import { cleanup, CONFIG, REPO, sh, toml, until, world, write } from "./helpers.ts";

setDefaultTimeout(240_000);

type World = ReturnType<typeof world>;
const servers: { stop: () => Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.stop()));
});
afterAll(cleanup);

/** The server as a process of its own, from a copy of lazyass that has only the test's folders next to it. */
async function serve(w: World, env: Record<string, string> = {}) {
  const clone = join(w.root, "lazyass");
  if (!existsSync(clone))
    for (const part of ["package.json", "src", "agents", "recipes"])
      cpSync(join(REPO, "factory", part), join(clone, "factory", part), { recursive: true });
  const code = `import { serveApi } from ${JSON.stringify(join(clone, "factory", "src", "api", "server.ts"))};
const { url, key } = serveApi({ port: 0 });
console.log(JSON.stringify({ url, key }));`;
  const errors = join(w.root, `server-${servers.length}-${Date.now()}.log`);
  const p = Bun.spawn([process.execPath, "-e", code], {
    cwd: w.root,
    env: { ...w.env, ...env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: Bun.file(errors),
    windowsHide: true,
  });
  const first = await p.stdout.getReader().read();
  const { url, key } = JSON.parse(new TextDecoder().decode(first.value)) as { url: string; key: string };
  const auth = { Authorization: `Bearer ${key}` };
  const json = { ...auth, "Content-Type": "application/json" };
  const get = async <T>(path: string) => (await (await fetch(url + path, { headers: auth })).json()) as T;
  const send = (method: string, path: string, body: BodyInit, headers: Record<string, string> = json) =>
    fetch(url + path, { method, body, headers });
  const post = async <T = Changed>(path: string, body: object = {}): Promise<T> => {
    const r = await send("POST", path, JSON.stringify(body));
    const text = await r.text();
    if (!r.ok) throw new Error(`${path}: ${r.status} ${text}`);
    return JSON.parse(text) as T;
  };
  const server = {
    url,
    key,
    get,
    send,
    post,
    refused: async (path: string, body: object = {}, method = "POST") => {
      const r = await send(method, path, JSON.stringify(body));
      return [r.status, ((await r.json()) as ApiError).error.code];
    },
    thread: (name = "feat") => get<Thread>(`/v1/threads/${name}`),
    names: async () => (await get<Threads>("/v1/threads")).threads.map((t) => t.name),
    /** The id of the test's project, or of another by its name. */
    project: async (name = "project") =>
      (await get<Projects>("/v1/projects")).projects.find((p) => p.name === name)!.id,
    reaches: (status: Thread["status"], name = "feat") =>
      until(async () => (await server.thread(name)).status === status, 120_000),
    errors: () => readFileSync(errors, "utf8"),
    stop: async () => {
      await killTree(p.pid);
      p.kill("SIGKILL"); // if taskkill could not
      await p.exited;
    },
  };
  servers.push(server);
  return server;
}

const uuid = () => crypto.randomUUID();
const gated = { gate: "g", write: { "feature.txt": "done" }, commit: true };

test("over HTTP only: start, answer, pause, resume, pull request, cancel", async () => {
  const change = { write: { "more.txt": "x" }, commit: true };
  const w = world({ scenario: { dispatch: ["question"], build: [gated, change] } });
  const api = await serve(w);
  const project = await api.project();
  const started = await api.post("/v1/threads", {
    id: uuid(),
    project,
    name: "feat",
    request: " add\r\nit ",
    level: "max",
  });
  expect(started.thread).toMatchObject({ name: "feat", request: "add\nit", project: "project", projectId: project });
  await api.reaches("waiting");
  expect(await api.refused("/v1/threads/feat/pause")).toEqual([409, "not_allowed"]);
  const answered = await api.post("/v1/threads/feat/messages", { id: uuid(), text: "no, keep them" });
  expect(answered.thread.status).toBe("running");
  expect(answered.thread.messages).toMatchObject([{ text: "no, keep them" }]);
  await w.atGate("g");
  expect((await api.post("/v1/threads/feat/pause")).thread.actions).toContain("resume");
  w.go("g");
  await api.reaches("paused");
  expect((await api.post("/v1/threads/feat/resume")).thread.status).toBe("running");
  await api.reaches("done");
  expect(await api.thread()).toMatchObject({
    prUrl: "https://github.example/pr/1",
    messages: [{ text: "no, keep them", reply: "Will do: the new way" }],
  });
  // Finished work takes a change until its pull request is merged.
  const more = { id: uuid(), text: "more" };
  const pr = (state: string) => write(w.scenario, { "pr.json": JSON.stringify({ state, headRefOid: "0".repeat(40) }) });
  pr("MERGED");
  const refused = await api.send("POST", "/v1/threads/feat/messages", JSON.stringify(more));
  expect([refused.status, await refused.json()]).toEqual([
    409,
    { error: { code: "not_allowed", message: "[feat] its pull request is merged." } },
  ]);
  pr("OPEN");
  // Its sender was killed after the message was saved, or never got the answer: the same again is one message.
  const messages = join(w.home, "features", "feat", "messages");
  write(messages, { [`${String(Date.now()).padStart(15, "0")}-${more.id}`]: more.text });
  expect((await api.post("/v1/threads/feat/messages", more)).thread.messages.at(-1)).toMatchObject({
    text: "more",
    result: { goal: "The new way" },
  });
  expect((await api.post("/v1/threads/feat/messages", more)).thread.messages).toHaveLength(2);
  await until(() => w.state().messages.length === 2);
  await api.reaches("done");
  expect((await api.post("/v1/threads/feat/messages", more)).thread).toMatchObject({
    status: "done",
    messages: [{ text: "no, keep them" }, { text: "more", reply: "Will do: the new way" }],
  });
  expect((await api.post("/v1/threads/feat/cancel")).thread.status).toBe("cancelled");
  expect((await api.post("/v1/threads/feat/cancel")).thread.status).toBe("cancelled");
  expect(w.gh().at(-1).args.slice(0, 2)).toEqual(["pr", "close"]);
  expect(api.errors()).toBe("");
});

test("the command and HTTP on one thread", async () => {
  const w = world({ scenario: { dispatch: ["question"], build: [gated] } });
  const api = await serve(w);
  expect((await w.cli(["start", "--name", "feat", "add it"])).code).toBe(0);
  await api.reaches("waiting");
  await api.post("/v1/threads/feat/messages", { id: uuid(), text: "keep them" });
  await w.atGate("g");
  expect((await w.cli(["pause", "feat"])).out).toBe("[feat] pausing after this task.");
  await api.post("/v1/threads/feat/pause", { now: true });
  expect((await w.cli(["steer", "feat", "and blue"])).out).toContain("message saved");
  expect((await api.thread()).messages.map((m) => m.text)).toEqual(["keep them", "and blue"]);
  // The paused thread answers by itself. Resumed before that, the run would read it, with another reply.
  await until(async () => (await api.thread()).messages[1]!.reply);
  w.go("g");
  await api.post("/v1/threads/feat/resume");
  expect((await w.cli(["status", "feat", "--wait"])).out).toStartWith("[feat] done");
  expect((await api.thread()).messages.map((m) => m.reply)).toEqual([
    "Will do: the new way",
    "Will do: the new way\n\nI'll do this once you resume.",
  ]);

  // With a wrong config.toml, which an update only needs if there is something to do.
  write(w.home, { "config.toml": "featurs = 5" });
  write(w.scenario, {
    "pr.json": JSON.stringify({ state: "OPEN", headRefOid: sh(w.origin, "git", "rev-parse", "lazyass/feat") }),
  });
  expect(await w.cli(["update", "feat"])).toEqual({ code: 0, out: "[feat] main has not moved.", err: "" });
  write(w.home, { "config.toml": "" });

  // Main moves on, and the pull request is merged in the end.
  const pr = (state: string) =>
    write(w.scenario, {
      "pr.json": JSON.stringify({ state, headRefOid: sh(w.origin, "git", "rev-parse", "lazyass/feat") }),
    });
  pr("OPEN");
  expect(await api.refused("/v1/threads/feat/update")).toEqual([409, "not_allowed"]); // main has not moved
  expect((await api.post<Cleaned>("/v1/clean")).threads).toMatchObject([{ name: "feat", result: "skipped" }]);
  pr("MERGED");
  // Another clean, or any other command, has the lock: nothing runs.
  const held = lockFile(join(w.home, "features", "feat", "lock.db"), 1000)!;
  const why = "something else is busy with it. Try again in a moment.";
  expect((await api.post<Cleaned>("/v1/clean")).threads).toEqual([{ name: "feat", result: "skipped", why }]);
  held.close();
  const cleaned = await api.post<Cleaned>("/v1/clean");
  expect(cleaned.threads).toEqual([{ name: "feat", result: "cleaned" }]);
  expect(existsSync(w.worktree())).toBe(false);
  expect((await w.cli(["clean"])).out).toBe("Nothing to clean.");

  // Started over HTTP and cancelled with the command.
  await api.post("/v1/threads", { id: uuid(), project: await api.project(), request: "more", name: "other" });
  expect((await w.cli(["cancel", "other"])).out).toStartWith("[other] cancelled.");
  expect(await api.thread("other")).toMatchObject({ status: "cancelled", actions: [] });
});

test("a start and a message sent twice count once", async () => {
  const w = world({ scenario: { dispatch: ["question", "question"], build: [gated] } });
  const api = await serve(w);
  const request = { id: uuid(), project: await api.project(), request: "add the feature" };
  const start = async (body: object) => (await api.post("/v1/threads", body)).thread.name;
  const same = await Promise.all([start(request), start(request), start(request)]);
  expect([...new Set(same)]).toEqual(["add-the-feature"]);
  expect(await api.names()).toEqual(["add-the-feature"]);
  await api.reaches("waiting", "add-the-feature");

  const path = "/v1/threads/add-the-feature/messages";
  const message = { id: uuid(), text: "keep them" };
  await Promise.all([api.post(path, message), api.post(path, message)]);
  await w.atGate("g");
  await api.post(path, message); // handled by now
  // The server was killed after it saved these, before it could answer.
  await api.stop();
  const again = await serve(w);
  expect((await again.post("/v1/threads", request)).thread.name).toBe("add-the-feature");
  expect((await again.post(path, message)).thread.messages).toHaveLength(1);
  w.go("g");
  await again.reaches("done", "add-the-feature");
  expect((await again.post(path, message)).thread.messages).toHaveLength(1); // no refusal: it was taken

  // The same words with another id are another thread, and only a made-up name gets a number.
  const names = await Promise.all(
    [1, 2].map(async () => (await again.post("/v1/threads", { ...request, id: uuid() })).thread.name),
  );
  expect(names.sort()).toEqual(["add-the-feature-2", "add-the-feature-3"]);
  expect(await again.refused("/v1/threads", { ...request, id: uuid(), name: "add-the-feature" })).toEqual([
    409,
    "name_taken",
  ]);
});

/** A thread that waits for an answer, and what it takes to make it look like a killed action left it. */
async function waiting() {
  const w = world({ scenario: { dispatch: ["question"] } });
  const api = await serve(w);
  const request = { id: uuid(), project: await api.project(), request: "add it", name: "feat" };
  await api.post("/v1/threads", request);
  await api.reaches("waiting");
  const message = { id: uuid(), text: "keep them" };
  const mail = `features/feat/messages/${String(Date.now()).padStart(15, "0")}-${message.id}`;
  return {
    w,
    api,
    request,
    message,
    leaveMessage: () => write(w.home, { [mail]: message.text }),
    /** Saved as running, with nothing launched. `alive` gives a new run 30 seconds to come up. */
    saveRunning: (spawnedAt: number, more = {}) => {
      const state = { ...w.state(), status: "running", pid: undefined, spawnedAt, ...more };
      write(w.home, { "features/feat/state.json": JSON.stringify(state) });
    },
  };
}

for (const [when, spawnedAt] of [
  ["at once", () => Date.now()],
  ["much later", () => 0],
] as const)
  test(`a start that was killed before it launched the run goes on when it is sent again ${when}`, async () => {
    const { api, request, saveRunning } = await waiting();
    saveRunning(spawnedAt(), { question: undefined });
    expect((await api.post("/v1/threads", request)).thread.status).toBe("running");
    await until(async () => (await api.thread()).status === "done", 25_000);
  });

test("a message that was killed before it launched the run goes on when it is sent again at once", async () => {
  const { api, message, leaveMessage, saveRunning } = await waiting();
  leaveMessage();
  saveRunning(Date.now());
  expect((await api.post("/v1/threads/feat/messages", message)).thread.status).toBe("running");
  await until(async () => (await api.thread()).status === "done", 25_000);
  expect((await api.thread()).messages).toHaveLength(1);
});

test("a message that was left, while the thread still waits, is handled when it is sent again", async () => {
  const { api, message, leaveMessage } = await waiting();
  leaveMessage();
  await api.post("/v1/threads/feat/messages", message);
  await api.reaches("done");
  expect((await api.thread()).messages).toHaveLength(1);
});

test("a run that is only slow to come up is not launched twice", async () => {
  const { w, api, request, saveRunning } = await waiting();
  const now = Date.now();
  saveRunning(now, { question: undefined });
  write(w.home, { "features/feat/launched": `${now} ${process.pid}` }); // this test stands for its process
  expect((await api.post("/v1/threads", request)).thread.status).toBe("running");
  await Bun.sleep(3000);
  expect(w.state().pid).toBeUndefined();
  expect(w.calls()).toHaveLength(1);
});

test("an id stands for one request", async () => {
  const w = world({ scenario: { build: [gated] } });
  const api = await serve(w);
  const request = { id: uuid(), project: await api.project(), request: "add it", name: "feat" };
  await api.post("/v1/threads", request);
  for (const other of [{ request: "remove it" }, { name: "other" }, { level: "max" }])
    expect(await api.refused("/v1/threads", { ...request, ...other })).toEqual([409, "not_allowed"]);
  const message = { id: uuid(), text: "make it blue" };
  await api.post("/v1/threads/feat/messages", message);
  expect(await api.refused("/v1/threads/feat/messages", { ...message, text: "make it red" })).toEqual([
    409,
    "not_allowed",
  ]);
  expect(await api.names()).toEqual(["feat"]);
  expect((await api.thread()).messages.map((m) => m.text)).toEqual(["make it blue"]);
});

test("a refusal says what to do, and nothing that came from outside", async () => {
  const w = world();
  const second = join(w.root, "second");
  sh(w.root, "git", "clone", "-q", w.origin, second);
  sh(second, "git", "remote", "set-url", "origin", "https://github.com/somebody/second");
  await w.feature();
  const api = await serve(w);
  const own = sh(w.project, "git", "remote", "get-url", "origin");
  const texts: string[] = [];
  const says = async (path: string, body: object, message: string, method = "POST") => {
    const text = await (await api.send(method, path, JSON.stringify(body))).text();
    texts.push(text);
    expect((JSON.parse(text) as ApiError).error.message).toBe(message);
  };
  const details = "The details are where the server was started.";
  const start = async (message: string, more = {}, project = "project") =>
    says(
      "/v1/threads",
      { id: uuid(), project: await api.project(project), request: "x", name: "new", ...more },
      message,
    );

  const hook = join(w.project, ".git", "hooks", "post-checkout");
  write(w.project, { ".git/hooks/post-checkout": "#!/bin/sh\necho 'HOOK SAYS: hunter2' >&2\nexit 1\n" });
  chmodSync(hook, 0o755);
  await start(`[new] not started: git could not make its worktree. A git hook or a full disk can be why. ${details}`);
  rmSync(hook);
  expect(api.errors()).toContain("HOOK SAYS: hunter2"); // the user can find it there

  // A password with a slash in it: git doesn't recognize it as one, and quotes the whole address.
  sh(w.project, "git", "remote", "set-url", "origin", "http://me:pass/w0rd@127.0.0.1:1/a/project.git");
  await start(
    `[new] not started: origin could not be fetched. Check your connection and the address of origin. ${details}`,
  );
  expect(api.errors()).toContain("git fetch --quiet origin failed");
  sh(w.project, "git", "remote", "set-url", "origin", "https://me:pass#w0rd@github.com/a/project.git");
  const { projects } = await api.get<Projects>("/v1/projects");
  const problem = 'the address of "origin" is not a valid one. Correct it with: git remote set-url origin <url>';
  expect(projects.find((p) => p.name === "project")?.problem).toBe(problem);
  await start(`[new] not started: ${problem}`);
  sh(w.project, "git", "remote", "set-url", "origin", own);

  write(w.scenario, { "gh-auth": "hunter2 is not logged in" });
  const login = "gh can't use GitHub. Check your connection, or log in with: gh auth login.";
  await start(`[new] not started: ${login} ${details}`);
  rmSync(join(w.scenario, "gh-auth"));

  write(w.home, { "features/broken/state.json": "{hunter2" });
  await start(`[broken] is damaged: its state can't be read. ${details}`, { from: "broken" });
  rmSync(join(w.home, "features", "broken"), { recursive: true });
  await start(`[new] not started: "feat" belongs to another project. ${details}`, { from: "feat" }, "second");

  write(w.scenario, { "pr.json": "hunter2" });
  const github =
    "GitHub could not be asked about the pull request. Check your connection, or log in with: gh auth login";
  await says("/v1/threads/feat/update", {}, `${github}. ${details}`);
  write(w.scenario, { "pr.json": JSON.stringify({ state: "OPEN", headRefOid: "0".repeat(40) }) });
  write(w.worktree(), { "hunter2.txt": "x" });
  await says(
    "/v1/threads/feat/update",
    {},
    `[feat] there are uncommitted files in its worktree. Commit or remove them. ${details}`,
  );
  write(w.scenario, { "pr.json": JSON.stringify({ state: "MERGED", headRefOid: "0".repeat(40) }) });
  const cleaned = await api.post<Cleaned>("/v1/clean");
  expect(cleaned.threads).toEqual([
    { name: "feat", result: "skipped", why: "there are uncommitted files in its worktree." },
  ]);

  write(w.home, { "config.toml": "hunter2 = 5" });
  const settings = 'config.toml: it may only have the key "features". Example: features = 5';
  await says("/v1/settings", { threads: 3 }, `${settings}. ${details}`, "PATCH");
  await start(`${settings}. ${details}`);
  texts.push(JSON.stringify(await api.get<Info>("/v1/info")));
  write(w.home, { "config.toml": "" });
  for (const [toml, message] of [
    ["hunter2 = 5", ".lazyass/config.toml has a key that lazyass doesn't know. Correct it in the project."],
    ["check = [hunter2]", ".lazyass/config.toml is not valid TOML. Correct it in the project."],
    [
      'check = ["x"]\ncopy = ["../hunter2"]',
      '.lazyass/config.toml: "copy" must list paths inside the project, without "!" and "{}".',
    ],
    ["check = 3", '.lazyass/config.toml: "check" must be an array of non-empty strings.'],
  ] as const) {
    write(w.project, { ".lazyass/config.toml": toml });
    await start(`${message} ${details}`);
    texts.push(JSON.stringify(await api.get<Projects>("/v1/projects")));
  }

  for (const text of texts) expect(text).not.toMatch(/hunter2|w0rd|la-test-/);
  expect(api.errors()).toContain("hunter2 is not logged in");
  expect(api.errors()).not.toMatch(/w0rd/);
});

test("a run survives the server, and a queued thread gets its process back", async () => {
  const w = world({ scenario: { build: [gated] } });
  write(w.home, { "config.toml": "features = 1" });
  const api = await serve(w);
  const project = await api.project();
  await api.post("/v1/threads", { id: uuid(), project, request: "add it", name: "feat" });
  await w.atGate("g");
  await api.stop();
  w.go("g");
  expect((await w.cli(["status", "feat", "--wait"])).out).toStartWith("[feat] done");

  // As a reboot leaves it: queued, without the process that waits for a place.
  sh(w.project, "git", "worktree", "add", "-q", "-b", "lazyass/lost", w.worktree("lost"), "main");
  write(w.worktree("lost"), { ".lazyass/.gitignore": "*\n" });
  const { spec: _, why: __, recipe: ___, prUrl: ____, ...rest } = w.state();
  const lost = {
    ...rest,
    name: "lost",
    status: "queued",
    queuedAt: 1,
    spawnedAt: 0,
    pid: undefined,
    phase: "dispatch",
  };
  write(w.home, { "features/lost/state.json": JSON.stringify(lost) });
  await serve(w);
  await until(() => w.state("lost").status === "done", 120_000);
});

test("a lock that somebody holds stops only the request that needs it", async () => {
  const w = world({ scenario: { build: [gated] } });
  const api = await serve(w);
  await api.post("/v1/threads", { id: uuid(), project: await api.project(), request: "add it", name: "feat" });
  await w.atGate("g");
  const held = lockFile(join(w.home, "features", "feat", "mail.db"), 5000)!;
  // A body that never ends, which must not stay open for ever.
  let isOpen = true;
  const { host, port } = new URL(api.url);
  const socket = await Bun.connect({
    hostname: "127.0.0.1",
    port: Number(port),
    socket: { data() {}, close: () => void (isOpen = false) },
  });
  const head = ["POST /v1/clean HTTP/1.1", `Host: ${host}`, `Authorization: Bearer ${api.key}`];
  socket.write([...head, "Content-Type: application/json", "Content-Length: 50", "", "{"].join("\r\n"));

  let answered = false;
  const pausing = api.post("/v1/threads/feat/pause", { now: true }).finally(() => (answered = true));
  try {
    await Bun.sleep(11_000); // longer than Bun lets a connection be silent by itself
    const before = Date.now();
    await api.get("/v1/info");
    expect(Date.now() - before).toBeLessThan(3000);
    expect(answered).toBe(false);
  } finally {
    held.close();
  }
  expect((await pausing).thread.status).toBe("paused");
  await until(() => !isOpen, 15_000);
});

test("two clones and a worktree of one repository are one project", async () => {
  const w = world();
  const github = (folder: string, url: string) => sh(folder, "git", "remote", "set-url", "origin", url);
  // The copy that is named after the repository wins, although it is a worktree of the other.
  sh(w.project, "git", "worktree", "add", "-q", "-b", "side", join(w.root, "a-worktree"), "main");
  sh(w.root, "git", "clone", "-q", w.origin, join(w.root, "films"));
  github(w.project, "https://github.com/Somebody/Films.git");
  github(join(w.root, "films"), "git@github.com:somebody/films");
  // Another repository, with settings that are wrong, and one that can't get a pull request.
  sh(w.root, "git", "clone", "-q", w.origin, join(w.root, "wrong"));
  write(join(w.root, "wrong"), { ".lazyass/config.toml": "check = 3" });
  github(join(w.root, "wrong"), "https://github.com/somebody/wrong");
  sh(w.root, "git", "clone", "-q", w.origin, join(w.root, "lonely"));
  sh(join(w.root, "lonely"), "git", "remote", "remove", "origin");
  mkdirSync(join(w.root, "no-project"));

  const api = await serve(w);
  const { projects } = await api.get<Projects>("/v1/projects");
  expect(projects.map((p) => p.name)).toEqual(["films", "lonely", "wrong"]);
  const [films, lonely, wrong] = projects as [Project, Project, Project];
  expect(films).toEqual({
    id: expect.stringMatching(/^[0-9a-f]{16}$/),
    name: "films",
    settings: { setup: [], copy: [], ...CONFIG },
  });
  expect(lonely.problem).toContain('no "origin" remote');
  expect(wrong.settings).toBeUndefined();
  expect(wrong.problem).toContain('"check" must be an array');

  // A clone goes before a worktree, whatever the order of their names.
  renameSync(join(w.root, "films"), join(w.root, "zz"));
  write(join(w.root, "zz"), { ".lazyass/config.toml": "" });
  sh(join(w.root, "zz"), "git", "remote", "remove", "origin");
  const names = (await api.get<Projects>("/v1/projects")).projects.map((p) => p.name);
  expect(names).toContain("project");
  expect(names).not.toContain("a-worktree");

  // A path is no id.
  for (const project of [w.project, "../project", "project"])
    expect(await api.refused("/v1/threads", { id: uuid(), project, request: "x" })).toEqual([404, "not_found"]);
  expect(await api.refused("/v1/threads", { id: uuid(), project: wrong.id, request: "x" })).toEqual([
    422,
    "project_problem",
  ]);
  expect(await api.names()).toEqual([]);
});

test("threads at once is changed in the file, which keeps its comments", async () => {
  const w = world();
  const api = await serve(w);
  const file = join(w.home, "config.toml");
  const set = async (threads: number) =>
    (await (await api.send("PATCH", "/v1/settings", JSON.stringify({ threads }))).json()) as Info;
  expect((await set(4)).threads).toBe(4);
  expect(readFileSync(file, "utf8")).toBe("features = 4\n");
  const text = "# features = 9 was too much\r\n\r\n  features   = 5 # for now\r\n# the end";
  write(w.home, { "config.toml": text });
  expect((await set(2)).threads).toBe(2);
  expect(readFileSync(file, "utf8")).toBe(text.replace("= 5", "= 2"));
  write(w.home, { "config.toml": "# nothing yet" });
  await set(6);
  expect(readFileSync(file, "utf8")).toBe("# nothing yet\nfeatures = 6\n");

  for (const threads of [0, 1.5, -1, "3", null, 1e21])
    expect(await api.refused("/v1/settings", { threads }, "PATCH")).toEqual([400, "invalid"]);
  write(w.home, { "config.toml": "featurs = 5 # oops" });
  expect(await api.refused("/v1/settings", { threads: 3 }, "PATCH")).toEqual([500, "failed"]);
  expect(readFileSync(file, "utf8")).toBe("featurs = 5 # oops");
  expect(readdirSync(w.home).filter((f) => f.endsWith(".tmp"))).toEqual([]);
});

// Windows makes a link to a file only for an administrator.
test.skipIf(process.platform === "win32")(
  "a config.toml that is a link stays one, also with changes at once",
  async () => {
    const w = world();
    const api = await serve(w);
    const set = async (threads: number) =>
      (await api.send("PATCH", "/v1/settings", JSON.stringify({ threads }))).status;
    write(w.root, { "dotfiles/real.toml": "features = 3 # mine\n" });
    symlinkSync("real.toml", join(w.root, "dotfiles", "config.toml"));
    symlinkSync("../dotfiles/config.toml", join(w.home, "config.toml"));
    for (let i = 0; i < 10; i++) expect(await Promise.all([set(6), set(7)])).toEqual([200, 200]);
    expect(await set(4)).toBe(200);
    expect(readFileSync(join(w.root, "dotfiles", "real.toml"), "utf8")).toBe("features = 4 # mine\n");
    expect(lstatSync(join(w.home, "config.toml")).isSymbolicLink()).toBe(true);
    expect(readdirSync(join(w.root, "dotfiles")).sort()).toEqual(["config.toml", "real.toml"]);
  },
);

test("a config.toml that another program has open is changed once it is free, and nothing is left behind", async () => {
  const w = world();
  const api = await serve(w);
  const file = join(w.home, "config.toml");
  write(w.home, { "config.toml": "features = 3 # mine\n" });
  const set = async (threads: number) => (await api.send("PATCH", "/v1/settings", JSON.stringify({ threads }))).status;
  const leftovers = () => readdirSync(w.home).filter((f) => f.endsWith(".tmp"));

  const held = openSync(file, "r");
  try {
    const changing = set(4);
    await until(() => leftovers().length || readFileSync(file, "utf8").includes("4"));
    await Bun.sleep(200);
    closeSync(held);
    expect(await changing).toBe(200);
  } finally {
    try {
      closeSync(held);
    } catch {
      // closed above
    }
  }
  expect(readFileSync(file, "utf8")).toBe("features = 4 # mine\n");
  // Only Windows refuses it, and then it gives up after a while.
  const again = openSync(file, "r");
  try {
    expect(await set(5)).toBe(process.platform === "win32" ? 500 : 200);
  } finally {
    closeSync(again);
  }
  expect(leftovers()).toEqual([]);
  for (let i = 0; i < 10; i++) expect(await Promise.all([set(6), set(7)])).toEqual([200, 200]);
  expect(leftovers()).toEqual([]);
});

test("refuses what is not a request, and says nothing about what it did not expect", async () => {
  const w = world();
  const api = await serve(w);
  const project = await api.project();
  const good = { id: uuid(), project, request: "add it" };
  for (const body of [
    { ...good, path: w.project },
    { ...good, id: "1" },
    { ...good, id: undefined },
    { ...good, request: " \n" },
    { ...good, recipe: "huge" },
    { ...good, level: "low" },
    { ...good, name: "../x" },
    { ...good, from: "../x" },
    { ...good, context: null },
    [],
  ])
    expect([body, ...(await api.refused("/v1/threads", body))]).toEqual([body, 400, "invalid"]);
  const Authorization = `Bearer ${readFileSync(join(w.home, "key"), "utf8")}`;
  const status = async (method: string, path: string, body: BodyInit, type = "application/json") =>
    (await api.send(method, path, body, { Authorization, "Content-Type": type })).status;
  const text = JSON.stringify(good);
  expect(await status("POST", "/v1/threads", text, "text/plain")).toBe(415);
  expect(await status("POST", "/v1/threads", "{")).toBe(400);
  expect(await status("POST", "/v1/threads", new Uint8Array([0x22, 0xff, 0x22]))).toBe(400);
  expect(await status("POST", "/v1/threads", " ".repeat(1024 * 1024) + text)).toBe(413);
  expect(await status("DELETE", "/v1/threads", text)).toBe(405);
  expect(await status("POST", "/v1/info", text)).toBe(405);
  for (const path of ["/v1/revive", "/v1/threads/feat/run", "/v1/clean/feat", "/v1/threads/feat/pause/now"])
    expect(await status("POST", path, "{}")).toBe(404);
  expect(await api.refused("/v1/threads/nobody/pause")).toEqual([404, "not_found"]);
  expect(await api.names()).toEqual([]);

  write(w.home, { "features/broken/state.json": "{" });
  for (const action of ["pause", "resume", "cancel", "update"])
    expect(await api.refused(`/v1/threads/broken/${action}`)).toEqual([500, "failed"]);
  await api.names();
  await api.names();
  expect(api.errors().split("[broken] can't be shown").length).toBe(2); // once, not for every look

  // A folder where the lock should be: nobody expects that, so only the server's own output has it.
  const id = uuid();
  mkdirSync(join(w.home, "starts", `${id}.db`), { recursive: true });
  const unexpected = await api.send("POST", "/v1/threads", JSON.stringify({ ...good, id }));
  expect(unexpected.status).toBe(500);
  expect(await unexpected.text()).not.toContain("starts");
});

test("a start on another thread's branch uses the copy that has it", async () => {
  const w = world();
  sh(w.root, "git", "clone", "-q", w.origin, join(w.root, "origin")); // named after its repository, so it is chosen
  write(join(w.root, "origin"), { ".lazyass/config.toml": toml(CONFIG) });
  const api = await serve(w);
  const project = await api.project("origin");
  await w.feature();
  expect((await api.thread()).projectId).toBe(project);
  write(w.scenario, {
    "pr.json": JSON.stringify({ state: "OPEN", headRefOid: sh(w.project, "git", "rev-parse", "lazyass/feat") }),
  });
  await api.post("/v1/threads", { id: uuid(), project, request: "more", name: "next", from: "feat" });
  expect(w.state("next").project).toBe(w.state().project);
});

test("a long row of slashes is masked in no time", () => {
  const before = performance.now();
  maskWorktrees()("/".repeat(100_000));
  expect(performance.now() - before).toBeLessThan(500);
});
