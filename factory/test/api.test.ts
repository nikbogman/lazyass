import { afterAll, afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { dirname, join } from "node:path";

import { dropTickets, makePrivate, ticketLink } from "../src/api/key.ts";
import { serveApi } from "../src/api/server.ts";
import { threadOf } from "../src/api/thread.ts";
import type { Info, Thread, Threads } from "../src/api/types.ts";
import { load, type State } from "../src/state.ts";
import { cleanup, running, sh, until, world, write } from "./helpers.ts";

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
function serve(w: { home: string }, page?: Parameters<typeof serveApi>[0]["page"], port = 0) {
  process.env.LAZYASS_HOME = w.home;
  const server = serveApi({ port, page });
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
  // The paused thread answers by itself, and the process that read it ends.
  const reply = await until(async () => (await api.thread("one")).messages[0]?.reply);
  expect(reply).toBe("Will do: the new way\n\nI'll do this once you resume.");
  const { pid } = w.state("one");
  await until(() => !running(pid));
  const paused = await api.thread("one");
  expect(paused).toMatchObject({ actions: ["message", "resume", "cancel"], messages: [{ text: "make it blue" }] });
  expect(paused.agent).toBeUndefined();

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
    actions: ["message", "update", "cancel"],
    messages: [{ text: "no, keep them", reply: "Will do: the new way" }],
  });
  expect(done.question).toBeUndefined();
  expect(done.prUrl).toStartWith("https://");
  expect(done.updatedAt).toBeGreaterThan(Date.now() - 60_000);
  const spec = await api.get("/v1/threads/feat/documents/spec.md");
  expect(spec.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
  expect(await spec.text()).toContain("## Goal\nThe new way");
});

test("a question stays in the conversation, once, with the message that ended it", async () => {
  const [first, second] = ["Delete the old scores too? Recommended: no", "Drop the table? Recommended: no"];
  const reply = ["answer: They clutter.", `question: ${second}`, "answer: It is old.", { gate: "r", text: "change" }];
  const w = world({ scenario: { dispatch: ["question"], reply } });
  await w.feature();
  const api = serve(w);
  const say = async (words: string) => {
    await w.cli(["steer", "feat", words]);
    await w.atRest();
  };
  await say("why?");
  expect((await api.thread()).messages[0]).not.toHaveProperty("question"); // it is still open, below
  await say("hm");
  await say("why that?");
  await w.cli(["steer", "feat", "no"]);
  await w.atGate("r");
  // The second question is in the conversation already, as a reply.
  const talk = [
    { text: "why?", reply: "They clutter." },
    { text: "hm", reply: second, question: first },
    { text: "why that?", reply: "It is old." },
  ];
  const messages = async () => (await api.thread()).messages.map(({ id: _, ...m }) => m);
  expect(await messages()).toEqual([...talk, { text: "no" }]);
  w.go("r");
  await w.cli(["status", "feat", "--wait"]);
  expect(await messages()).toEqual([...talk, { text: "no", reply: "Will do: the new way" }]);
});

test("a question that is asked again in the same words is another one", async () => {
  const question = "Delete the old scores too? Recommended: no";
  const w = world({
    scenario: {
      dispatch: ["feature", "question"],
      plan: [{ gate: "p" }, "spec problem: the list has no ratings"],
      reply: [`question: ${question}`, "change", { gate: "r", text: `question: ${question}` }, "change"],
    },
  });
  const say = (words: string) => w.cli(["steer", "feat", words]);
  const ended = () => w.atRest();
  await w.cli(["start", "--name", "feat", "--recipe", "feature", "add the feature"]);
  await w.atGate("p");
  await say("hm");
  w.go("p");
  expect(await ended()).toStartWith("[feat] waiting");
  const api = serve(w);
  const [hm] = (await api.thread()).messages;
  expect((await api.thread()).question?.message).toBe(hm!.id);
  // As an older version saved it.
  const { askedBy, ...old } = w.state();
  expect(askedBy).toBe(hm!.id);
  write(w.home, { "features/feat/state.json": JSON.stringify(old) });
  expect((await api.thread()).question?.message).toBe(hm!.id);

  await say("no");
  expect(await ended()).toStartWith("[feat] waiting");
  expect((await api.thread()).question).toEqual({ text: question, options: [] }); // no reply: the Dispatcher's own
  await say("no, really");
  await w.atGate("r");
  expect((await api.thread()).messages[2]).toMatchObject({ text: "no, really", question });
  w.go("r");
  expect(await ended()).toStartWith("[feat] waiting");
  expect((await api.thread()).question?.message).toBe((await api.thread()).messages[2]!.id);
  await say("no!");
  expect(await ended()).toStartWith("[feat] done");
  expect((await api.thread()).messages.map((m) => [m.text, m.question])).toEqual([
    ["hm", undefined],
    ["no", undefined],
    ["no, really", question],
    ["no!", undefined],
  ]);
});

test("a cancelled thread keeps the question that was open, and no other", async () => {
  const question = "Delete the old scores too? Recommended: no";
  const w = world({ scenario: { dispatch: ["question"] } });
  await w.feature();
  const waiting = w.state();
  await w.cli(["cancel", "feat"]);
  const api = serve(w);
  expect((await api.thread()).question).toEqual({ text: question, options: [] });
  const shown = async (more: object) => {
    write(w.home, { "features/feat/state.json": JSON.stringify({ ...waiting, status: "cancelled", ...more }) });
    return (await api.thread()).question;
  };
  expect(await shown({ askedBy: undefined })).toBeUndefined(); // from an older version: it may have been answered
  const messages = [{ id: "1", words: "hm", reply: question }];
  expect(await shown({ askedBy: "1", messages })).toBeUndefined(); // the reply has it
});

test("an answer that is being read has its question, and a state of an older version has none", async () => {
  const w = world({ scenario: { dispatch: ["question"], reply: [{ gate: "r" }] } });
  await w.feature();
  const api = serve(w);
  await w.cli(["steer", "feat", "no"]);
  await w.atGate("r");
  const question = "Delete the old scores too? Recommended: no";
  expect((await api.thread()).messages).toMatchObject([{ text: "no", question }]);
  w.go("r");
  await w.cli(["status", "feat", "--wait"]);
  expect((await api.thread()).messages).toMatchObject([{ text: "no", question, reply: "Will do: the new way" }]);

  const old = { ...w.state(), messages: w.state().messages.map(({ question: _, ...m }: any) => m) };
  write(w.home, { "features/feat/state.json": JSON.stringify(old) });
  const [message] = (await api.thread()).messages;
  expect(message).toEqual({ id: expect.any(String), text: "no", reply: "Will do: the new way" });
});

test("a run that ends while it is looked at did not stop unexpectedly", async () => {
  const w = world();
  await w.feature();
  process.env.LAZYASS_HOME = w.home;
  const readBefore = { ...load("feat"), status: "running", spawnedAt: 0 } as State;
  const project = { id: "x", name: "project", folder: w.project };
  expect(threadOf({ state: readBefore, overlaps: [], pending: [], runs: [] }, project).status).toBe("done");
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
    reason: "Checks still fail after 3 attempts (task 1/2). The computer it runs on has the rest.",
    actions: ["message", "cancel"],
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
    reason: "Checks still fail after 3 attempts (task 1/2). The notes tell more.",
    notes: ["The pull request could not be made or brought up to date."],
    actions: ["resume", "cancel"],
  });
});

test("a reason never holds what a hook or an agent said, wherever that starts", async () => {
  const said = "CHECK SAYS: not done, token=hunter2";
  const failing = world({ scenario: { build: [{ fail: said }] } });
  await failing.feature();
  expect(failing.state().reason).toBe(`The Builder failed: ${said}`);
  const rest = "The computer it runs on has the rest.";
  expect((await serve(failing).thread()).reason).toBe(`The Builder failed. ${rest}`);

  const w = world();
  write(w.project, { ".git/hooks/pre-push": `#!/bin/sh\necho "${said}" >&2\nexit 1\n` });
  chmodSync(join(w.project, ".git", "hooks", "pre-push"), 0o755);
  await w.feature();
  expect(w.state().reason.split("\n")[0]).toContain(said);
  const api = serve(w);
  const failed = await api.thread();
  expect(failed.reason).toBe(`The pull request could not be made or brought up to date. ${rest}`);
  expect(failed.actions).toContain("resume");

  const shown = async (reason: string, more = {}) => {
    write(join(w.home, "features", "feat"), { "state.json": JSON.stringify({ ...w.state(), reason, ...more }) });
    const text = await (await api.get("/v1/threads/feat")).text();
    expect(text).not.toContain("hunter2");
    return (JSON.parse(text) as Thread).reason;
  };
  // Known words, with something from outside behind them.
  for (const [reason, sentence] of [
    [`The Builder changed nothing. It said: ${said}`, "The Builder changed nothing."],
    [`The Planner failed: ${said}`, "The Planner failed."],
    [`The Planner's plan.md was rejected twice. ${said}`, "The Planner's plan.md was rejected twice."],
    [`The Builder touched forbidden files: ${said}`, "The Builder touched forbidden files. Nothing was pushed."],
    [`Handover failed: gh pr create failed: ${said}`, "The pull request could not be made or brought up to date."],
    [`lazyass failed: ${said}`, "The factory itself failed at this step: handover."],
    [`Setup failed. ${said}`, "Setup failed."],
    [`not found: ${said}`, "The Explorer did not find the cause of the bug."],
    [`Checks still fail after 3 attempts (${said}).`, "Checks still fail after 3 attempts."],
    [`The update from main failed and was undone: ${said}`, "The update failed and was undone."],
    [
      `The update from main failed and was undone: Checks still fail after 2 attempts.\n${said}`,
      "The update failed and was undone. Checks still fail after 2 attempts.",
    ],
  ] as const)
    expect(await shown(reason)).toBe(`${sentence} ${rest}`);
  // Only the review holds the findings, and only a reason about findings is about it.
  const reviews = [[{ id: "R1", blocking: true, title: "The year is missing", body: "It drops it." }]];
  expect(await shown(`Still blocking after 3 review rounds: ${said}`, { reviews })).toBe(
    "Still blocking after 3 review rounds. The review tells more.",
  );
  expect(await shown(`The Builder failed: ${said}`, { reviews })).toBe(`The Builder failed. ${rest}`);
  const undone = `The update from main failed and was undone: Still blocking after 3 review rounds: ${said}`;
  expect(await shown(undone, { reviews })).toBe(
    `The update failed and was undone. Still blocking after 3 review rounds. ${rest}`,
  );
  // Nothing was left out, so there is no rest to tell.
  expect(await shown("The Builders changed nothing.")).toBe("The Builders changed nothing.");
  // Unknown words, and known ones that are not at the start.
  for (const reason of [said, `${said}\nThe Builder failed: x`])
    expect(await shown(reason, { phase: "blocked" })).toBe(
      `It stopped unexpectedly at this step: build, attempt 1. ${rest}`,
    );

  // A Builder that finds a quick too big says why, and that ends up in the spec.
  const why = `feature: moved up from quick: ${said}`;
  await shown("Setup failed.", { movedUp: said, why, spec: w.state().spec.replace(/^quick$/m, why) });
  expect((await api.thread()).why).toBe("feature: moved up from quick");
  const spec = await (await api.get("/v1/threads/feat/documents/spec.md")).text();
  expect(spec).toContain("moved up from quick\n");
  expect(spec).not.toContain("hunter2");
});

test("no text says where a worktree is, however it is written", async () => {
  const w = world();
  await w.feature();
  const wt = join(realpathSync.native(w.home), "worktrees", "feat");
  const slashes = wt.replaceAll("\\", "/");
  const ways = [`${wt}/a.ts`, `${slashes}/a.ts`, `${wt}\\a.ts`, `${slashes.replace(/\/(?=[^/]*$)/, "\\")}/a.ts`];
  if (process.platform === "win32")
    ways.push(`${wt.toLowerCase()}/a.ts`, `${wt.replaceAll("\\", "\\\\")}/a.ts`, slashes.replace(/^(\w):/, "/$1"));
  const text = `See ${ways.join(" and ")}.`;
  const spec = `## Request\nadd the feature\n\n## Recipe\nquick\n\n## Goal\n${text}\n\n## Out of scope\nNone\n\n## Assumptions\n- ${text}\n\n## Done when\n- [ ] ${text}\n`;
  const finding = { id: "B1", blocking: true, title: text, body: text };
  const state = {
    ...w.state(),
    spec,
    why: text,
    plan: { text, tasks: [text] },
    cause: { text, summary: text },
    removals: { text, remove: text, unsure: text, sha: "1" },
    reviews: [[finding]],
    messages: [{ id: "1", words: text, reply: text }],
    app: { sha: "1", passed: true, report: { tried: `- ${text}`, broken: text, untested: text } },
  };
  const api = serve(w);
  const names = ["spec.md", "plan.md", "cause.md", "removals.md", "findings.md"];
  const paths = ["/v1/threads", "/v1/threads/feat", ...names.map((f) => `/v1/threads/feat/documents/${f}`)];
  for (const status of [
    { status: "waiting", question: text },
    { status: "stuck", reason: text },
  ]) {
    write(join(w.home, "features", "feat"), { "state.json": JSON.stringify({ ...state, ...status }) });
    for (const path of paths) {
      const answer = await api.get(path);
      expect(answer.status).toBe(200);
      const body = await answer.text();
      expect(body).toContain("See the worktree/a.ts and the worktree/a.ts and ");
      expect(body.toLowerCase()).not.toMatch(/worktrees|la-test-/);
    }
  }
  const stuck = await api.thread();
  expect(stuck.notes[0]).toStartWith("B1: See the worktree/a.ts");
});

test("a thread that can't be shown doesn't take the list with it", async () => {
  const w = world();
  await w.feature();
  const state = (name: string, more = {}) => JSON.stringify({ ...w.state(), name, ...more });
  write(join(w.home, "features"), {
    "renamed/state.json": state("zz", { status: "running", pid: 1 }),
    "copied/state.json": state("feat"),
    "broken/state.json": "{",
    "odd/state.json": state("odd"),
    "odd/log.jsonl/x": "a folder, not a file",
  });
  const api = serve(w);
  expect((await api.threads()).map((t) => t.name)).toEqual(["feat"]);
  const damaged = ["broken", "copied", "odd", "renamed"];
  expect((await api.info()).damaged).toEqual(damaged);
  for (const name of damaged) {
    const answer = await api.get(`/v1/threads/${name}`);
    expect(answer.status).toBe(500);
    expect(await answer.json()).toEqual({
      error: { code: "failed", message: `[${name}] is damaged: its files can't be read.` },
    });
  }
  expect((await api.get("/v1/threads/renamed/documents/spec.md")).status).toBe(500);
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
  expect(wrong.settingsProblem).toStartWith('config.toml: "features" must be a whole number of 1 or more');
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
      { Cookie: `${cookie}=${api.key}` },
    ] as Record<string, string>[])
      expect((await api.get(path, headers)).status).toBe(401);
  expect((await api.get(`/?key=${wrong}`, {})).status).toBe(401);
  expect((await api.get(`/v1/info?key=${api.key}`, {})).status).toBe(401);

  const link = await api.get(`/?key=${api.key}&thread=feat`, {});
  expect([link.status, link.headers.get("location")]).toEqual([303, "/?thread=feat"]);
  const set = link.headers.get("set-cookie")!;
  expect(set).toContain("HttpOnly");
  expect(set).toContain("SameSite=Strict");
  expect(set).toContain("Max-Age=31536000"); // it outlives the browser
  const page = await api.get("/", { Cookie: `a=b; ${set.split(";")[0]}` });
  expect([page.status, await page.text()]).toEqual([200, "the page"]);

  // After a new start on the same port the key still works, and this login doesn't.
  expect(set).not.toContain(api.key);
  const { port } = api;
  await api.stop();
  const again = serve(w, () => new Response("the page"), port);
  expect(again.key).toBe(api.key);
  expect((await again.get("/v1/info", { Cookie: set.split(";")[0]! })).status).toBe(401);
  expect((await again.get("/v1/info")).status).toBe(200);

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

/** One entry in the whole list, with full access, and nothing inherited. */
function expectPrivate(file: string) {
  const out = sh(dirname(file), "icacls", file);
  if (out.match(/:\([^\r\n]+/g)?.join() !== ":(F)") throw new Error(`Others have access too:\n${out}`);
}

test("behind a proxy, only its own address gets in, and a login outlives a restart", async () => {
  const w = world();
  const publicUrl = "https://lazyass.example.com";
  process.env.LAZYASS_HOME = w.home;
  const start = (port = 0) => {
    const server = serveApi({ port, publicUrl });
    servers.push(server);
    return server;
  };
  const first = start();
  const port = Number(new URL(first.url).port);
  const status = async (host: string, ...lines: string[]) =>
    Number((await raw(port, ["GET /v1/info HTTP/1.1", `Host: ${host}`, ...lines])).split(" ")[1]);
  const withKey = `Authorization: Bearer ${first.key}`;

  // A proxy passes on the public name, or puts in the address where it reaches this server.
  for (const host of ["lazyass.example.com", `192.168.1.20:${port}`, `[fd00::20]:${port}`]) {
    expect([host, await status(host, withKey, `Origin: ${publicUrl}`)]).toEqual([host, 200]);
    expect([host, await status(host, withKey)]).toEqual([host, 200]);
    expect([host, await status(host)]).toEqual([host, 401]);
    for (const origin of ["https://evil.example", `http://${host}`, "null"])
      expect([host, origin, await status(host, withKey, `Origin: ${origin}`)]).toEqual([host, origin, 403]);
  }
  for (const host of [
    "evil.example",
    `evil.example:${port}`,
    "lazyass.example.com.evil.example",
    "1.2.3.4.evil.example",
  ])
    expect([host, await status(host, withKey)]).toEqual([host, 403]);
  expect(await status(`127.0.0.1:${port}`, withKey, `Origin: http://127.0.0.1:${port}`)).toBe(200);

  const login = async (host: string) => {
    const link = new URL(ticketLink(port, publicUrl));
    expect(link.origin).toBe(publicUrl);
    const answer = await raw(port, [`GET /${link.search} HTTP/1.1`, `Host: ${host}`]);
    return /^set-cookie: (.+)$/im.exec(answer)![1]!.trim();
  };
  const [far, near] = [await login("lazyass.example.com"), await login(`127.0.0.1:${port}`)];
  expect(far).toContain("; Secure");
  expect(near).not.toContain("Secure");
  const cookie = (set: string) => `Cookie: ${set.split(";")[0]}`;
  expect(await status("lazyass.example.com", cookie(far))).toBe(200);
  expect(await status("lazyass.example.com", cookie(near))).toBe(401);
  expect(await status(`127.0.0.1:${port}`, cookie(far))).toBe(401);

  await first.stop();
  start(port);
  expect(await status("lazyass.example.com", cookie(far))).toBe(200);
  expect(await status(`127.0.0.1:${port}`, cookie(near))).toBe(401);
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
    expectPrivate(file);
    // A new file may start with entries of its own for others, as an administrator's does.
    write(w.home, { other: "" });
    const other = join(w.home, "other");
    sh(w.home, "icacls", other, "/grant", "*S-1-5-32-545:R", "*S-1-5-32-544:F");
    expect(() => expectPrivate(other)).toThrow();
    makePrivate(other);
    expectPrivate(other);
  } else expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(existsSync(`${file}.${process.pid}.tmp`)).toBe(false);
});

test("only the user can put a ticket where the server looks for it", () => {
  const w = world();
  process.env.LAZYASS_HOME = w.home;
  const folder = join(w.home, "tickets");
  mkdirSync(folder, { recursive: true });
  if (process.platform === "win32") sh(w.home, "icacls", folder, "/grant", "*S-1-5-32-545:(OI)(CI)F");
  else chmodSync(folder, 0o777);
  write(folder, { "8700-planted": "" });
  dropTickets(8700); // what a server does first
  expect(readdirSync(folder)).toEqual([]);
  ticketLink(8700);
  if (process.platform === "win32") {
    expect(
      sh(w.home, "icacls", folder)
        .match(/:\([^\r\n]+/g)
        ?.join(),
    ).toBe(":(OI)(CI)(F)");
    expect(
      sh(w.home, "icacls", join(folder, readdirSync(folder)[0]!))
        .match(/:\([^\r\n]+/g)
        ?.join(),
    ).toBe(":(I)(F)");
  } else expect(statSync(folder).mode & 0o777).toBe(0o700);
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
