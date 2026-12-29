// `lazyass app`: the real command, and its page in an installed Chromium.
import { afterAll, afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, cpSync, existsSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";

import { findBrowser } from "../src/app-checks/browser.ts";
import { killTree } from "../src/process.ts";
import { cleanup, REPO, until, world, write } from "./helpers.ts";

setDefaultTimeout(180_000);

let installed = true;
try {
  findBrowser();
} catch (e: any) {
  installed = false;
  console.warn(`Skipping the tests of the page: ${e.message}`);
}

type World = ReturnType<typeof world>;
const running: { stop: () => Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(running.splice(0).map((r) => r.stop()));
});
afterAll(cleanup);

/** A copy of lazyass that has only the test's folders next to it. */
function copyOf(w: World, o: { packages: boolean }): string {
  const clone = join(w.root, "lazyass");
  for (const part of [
    "factory/package.json",
    "factory/src",
    "factory/agents",
    "factory/recipes",
    "factory/test/fake.ts",
  ])
    cpSync(join(REPO, part), join(clone, part), { recursive: true });
  for (const part of ["app/package.json", "app/server", "app/page", ".github/logo.svg"])
    cpSync(join(REPO, part), join(clone, part), { recursive: true });
  if (o.packages) symlinkSync(join(REPO, "app", "node_modules"), join(clone, "app", "node_modules"), "junction");
  return realpathSync.native(clone); // as the command prints it: the temp folder can be a short name or a link
}

/** What `BROWSER` is set to: it writes down the link it is given. */
function linkCatcher(w: World) {
  const file = join(w.root, "link");
  const windows = process.platform === "win32";
  const path = join(w.root, windows ? "open.cmd" : "open.sh");
  write(
    w.root,
    windows ? { "open.cmd": `@echo %*> "${file}"\r\n` } : { "open.sh": `#!/bin/sh\necho "$1" > "${file}"\n` },
  );
  chmodSync(path, 0o755);
  const link = () =>
    existsSync(file) ? /http:[^\s"]*key=[0-9a-f]{64}/.exec(readFileSync(file, "utf8"))?.[0] : undefined;
  return { path, link, forget: () => rmSync(file, { force: true }) };
}

/** `lazyass app`, until the test ends. */
async function app(w: World, clone: string, port = 0) {
  const catcher = linkCatcher(w);
  catcher.forget();
  const p = Bun.spawn([process.execPath, join(clone, "factory", "src", "cli.ts"), "app", "--port", String(port)], {
    cwd: w.root,
    env: { ...w.env, BROWSER: catcher.path },
    stdin: "ignore",
    stdout: Bun.file(join(w.root, "app.out")),
    stderr: "inherit",
    windowsHide: true,
  });
  const stop = async () => {
    await killTree(p.pid);
    await p.exited;
  };
  running.push({ stop });
  const link = new URL(await until(catcher.link));
  return { link, port: Number(link.port), out: () => readFileSync(join(w.root, "app.out"), "utf8"), stop, catcher };
}

/** The Verifier's browser on the page. It reaches nothing but 127.0.0.1, and tells of every request that failed. */
function browse(w: World, port: number) {
  const dirs = { shots: join(w.root, "shots"), profile: join(w.root, `profile-${running.length}`) };
  const options = JSON.stringify({ url: `http://127.0.0.1:${port}`, hosts: [], ...dirs });
  const p = Bun.spawn([process.execPath, join(REPO, "factory", "src", "app-checks", "browser.ts"), options], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
    windowsHide: true,
  });
  running.push({
    stop: async () => {
      void p.stdin.end();
      await p.exited;
    },
  });
  const answers = new Map<number, any>();
  void (async () => {
    let text = "";
    for await (const chunk of p.stdout.pipeThrough(new TextDecoderStream())) {
      const lines = (text + chunk).split("\n");
      text = lines.pop()!;
      for (const line of lines) {
        const message = JSON.parse(line);
        answers.set(message.id, message);
      }
    }
  })();
  let id = 0;
  async function call(name: string, args: object = {}): Promise<string> {
    const n = ++id;
    const message = { jsonrpc: "2.0", id: n, method: "tools/call", params: { name, arguments: args } };
    void p.stdin.write(JSON.stringify(message) + "\n");
    void p.stdin.flush();
    const { result, error } = await until(() => answers.get(n), 90_000);
    const said: string = error?.message ?? result.content[0].text;
    if (error || result.isError) throw new Error(`${name}: ${said}`);
    return said;
  }
  const refOf = (page: string, name: RegExp) => {
    const line = page.split("\n").find((l) => name.test(l) && l.includes("[ref="));
    if (!line) throw new Error(`No ${name} in:\n${page}`);
    return /\[ref=(e\d+)\]/.exec(line)![1];
  };
  return {
    open: (path: string, on: object = { screen: "phone", width: 390, height: 844, touch: true }) =>
      call("open", { ...on, path }),
    wait: (text: string, screen = "phone", more: object = {}) => call("wait", { screen, text, seconds: 30, ...more }),
    press: (key: string, screen = "phone") => call("press", { screen, key }),
    problems: () => call("problems"),
    /** Clicks what has this name in the page as it is now. */
    click: async (name: RegExp, screen = "phone") => {
      return call("click", { screen, ref: refOf(await call("look", { screen }), name) });
    },
    look: (screen = "phone") => call("look", { screen }),
    /** Goes on with the Tab key until this has the focus, as somebody without a mouse does. */
    tabTo: async (name: RegExp, screen = "phone") => {
      let page = "";
      for (let i = 0; i < 40; i++) {
        page = await call("press", { screen, key: "Tab" });
        if (page.split("\n").some((l) => name.test(l) && l.includes(" focused"))) return page;
      }
      throw new Error(`Tab never reaches ${name}:\n${page}`);
    },
    type: async (name: RegExp, text: string, screen = "phone", submit = false) =>
      call("type", { screen, ref: refOf(await call("look", { screen }), name), text, submit }),
  };
}
/** Between the page and the server: `onPost` decides what happens to what the page sends. */
function between(
  port: number,
  onPost: (pass: (more?: { body?: string; cookie?: string }) => Promise<Response>, body: string) => Promise<Response>,
) {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      const url = new URL(request.url);
      url.port = String(port);
      const headers = new Headers(request.headers);
      headers.set("host", url.host);
      if (headers.has("origin")) headers.set("origin", url.origin);
      const pass = ({ body, cookie }: { body?: string; cookie?: string } = {}) => {
        if (cookie !== undefined) headers.set("cookie", cookie);
        headers.delete("content-length");
        return fetch(url, { method: request.method, headers, body, redirect: "manual" });
      };
      if (request.method !== "POST") return pass();
      const body = await request.text();
      return onPost((more) => pass({ body, ...more }), body);
    },
  });
  running.push({ stop: () => server.stop(true) });
  return server.port!;
}
const pathOf = (link: URL) => link.pathname + link.search;

describe.skipIf(!installed)("the page", () => {
  test("shows the threads, opens one, and follows what the command does to it", async () => {
    const w = world();
    const own = w.own("sort-by-rating", { build: [{ gate: "g", write: { "feature.txt": "done" }, commit: true }] });
    await own.start();
    await own.atGate();
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    const page = browse(w, port);
    await page.open(pathOf(link));
    const list = await page.wait("sort-by-rating");
    expect(list).toMatch(/path: \/projects\/[0-9a-f]{16}\n/); // without the key
    expect(list).toContain('heading "In progress"');
    expect(list).toMatch(/link "sort-by-rating Building/);

    await page.click(/link "sort-by-rating/);
    const opened = await page.wait("add the feature");
    expect(opened).toContain("path: /threads/sort-by-rating\n");
    expect(opened).toContain('heading "sort-by-rating" focused level=1');
    expect(opened).toContain('heading "Building" level=2');

    await own.run("pause", "sort-by-rating", "--now");
    expect(await page.wait("Paused by you")).not.toContain("Nothing needed from you");

    // The same address in another window: the thread beside the list.
    const desktop = { screen: "desktop", width: 1440, height: 900 };
    await page.open(pathOf(link), desktop);
    await page.open("/threads/sort-by-rating", desktop);
    const wide = await page.wait('heading "Paused by you"', "desktop");
    expect(wide).toMatch(/link "sort-by-rating Paused by you"/);
    // A picture, font or script from another host would have failed. A `fetch` to one is refused without a trace here,
    // so the rule that refuses it is checked too.
    expect(await page.problems()).toBe("None.");
    const signedIn = await fetch(link, { redirect: "manual" });
    const cookie = signedIn.headers.get("set-cookie")!.split(";")[0]!;
    const served = await fetch(new URL("/threads/sort-by-rating", link), { headers: { cookie } });
    expect(await served.text()).toContain("<html");
    const rules = served.headers.get("content-security-policy")!.split("; ");
    expect(rules).toContain("default-src 'none'");
    expect(rules.join(" ")).not.toMatch(/https?:|wss?:|\*/);
  });

  test("starts a thread, answers it, pauses, resumes and cancels it with the keyboard alone", async () => {
    const task = (gate: string, file: string) => ({ gate, write: { [file]: "done" }, commit: true });
    const build = [task("one", "feature.txt"), task("two", "part.txt")];
    const w = world({ scenario: { dispatch: ["question"], build } });
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    const page = browse(w, port);
    const [on, key] = ["desktop", (name: string) => page.press(name, "desktop")];
    await page.open(pathOf(link), { screen: on, width: 1440, height: 900 });
    await page.wait("No threads yet", on);
    await page.tabTo(/link "New request"/, on);
    expect(await key("Enter")).toMatch(/path: \/projects\/[0-9a-f]{16}\/new\n/);

    // `type` also clicks the field, which has the focus by then.
    await page.tabTo(/textbox "What do you want\?"/, on);
    await page.type(/textbox "What do you want\?"/, "Sort films by rating", on);
    await page.wait('radio "Feature', on);
    await page.tabTo(/radio "Decide for me.*checked=true/, on);
    for (let i = 0; i < 4; i++) await key("ArrowDown");
    expect(await page.look(on)).toMatch(/radio "Feature.*checked=true/);
    await page.tabTo(/button "Start"/, on);
    await key("Enter");
    const name = "sort-films-by-rating";
    const asked = await page.wait("Delete the old scores too?", on);
    expect(asked).toContain(`path: /threads/${name}\n`);
    expect(w.state(name)).toMatchObject({ request: "Sort films by rating", forced: "feature" });

    await page.tabTo(/textbox "Type your answer"/, on);
    await page.type(/textbox "Type your answer"/, "No, keep them", on, true);
    const building = await page.wait("Building task 1 of 2", on);
    expect(building).toMatch(/No, keep them[^]*Will do: the new way/);
    expect(building).toContain('textbox "Ask for a change"');

    await page.tabTo(/"More"/, on);
    await key("Enter");
    // Escape closes the menu, and the focus is where it was.
    await page.tabTo(/button "Pause"/, on);
    expect(await key("Escape")).toMatch(/"More".*expanded=false.*focused/);
    await key("Enter");
    await page.tabTo(/button "Pause"/, on);
    await key("Enter");
    await page.wait("It pauses as soon as this step is done.", on);
    w.go("one");
    await page.wait("Paused by you", on);
    await page.tabTo(/button "Resume"/, on);
    await key("Enter");
    expect(await page.wait("Building task 2 of 2", on)).toContain(`heading "${name}" focused`);

    await page.tabTo(/"More"/, on);
    await key("Enter");
    await page.tabTo(/button "Cancel thread"/, on);
    // Asked first, and what does nothing has the focus.
    expect(await key("Enter")).toMatch(/dialog "Cancel sort-films-by-rating\?"[^]*button "Keep it" focused/);
    expect(await key("Enter")).toMatch(/"More".*focused/);
    expect(w.state(name).status).toBe("running");
    await key("Enter");
    await page.tabTo(/button "Cancel thread"/, on);
    await key("Enter");
    await page.tabTo(/button "Cancel thread"/, on);
    await key("Enter");
    const cancelled = await page.wait("Cancelled by you", on);
    expect(cancelled).toContain("To try again, start a new thread.");
    expect(cancelled).toContain(`heading "${name}" focused`);
    expect(cancelled).not.toMatch(/textbox|"More"/);
    expect(w.state(name).status).toBe("cancelled");
    expect(await page.problems()).toBe("None.");
  });

  test("keeps what was typed while the server is down, and sends it once", async () => {
    const w = world({ scenario: { dispatch: ["question"], build: [{ gate: "g" }] } });
    await w.feature();
    const clone = copyOf(w, { packages: true });
    const first = await app(w, clone);
    const page = browse(w, first.port);
    await page.open(pathOf(first.link));
    await page.open("/threads/feat");
    await page.wait("Type your answer");
    await first.stop();
    await page.type(/textbox "Type your answer"/, "No, keep them", "phone", true);
    expect(await page.wait("Not sent")).toContain("No, keep them");
    await page.type(/textbox "Type your answer"/, "And one more thing");

    await app(w, clone, first.port);
    await page.wait("No connection.", "phone", { gone: true });
    // A reload loses neither the message nor what is still in the field.
    const reloaded = await page.open("/threads/feat");
    expect(reloaded).toContain("And one more thing");
    expect(await page.wait("Not sent")).toContain("No, keep them");
    expect(w.state().messages).toBeUndefined();
    await page.click(/button "Send again"/);
    const sent = await page.wait("Will do: the new way");
    expect(sent.split("No, keep them")).toHaveLength(2);
    expect(sent).not.toContain("Not sent");
    expect(sent).toContain("And one more thing");
    expect((await page.open("/threads/feat")).split("No, keep them")).toHaveLength(2);
    await page.wait("Building");
    expect(w.state().messages.map((m: any) => m.words)).toEqual(["No, keep them"]);
  });

  test("starts one thread when the first answer was lost, and says why one can't be started", async () => {
    const w = world({ scenario: { dispatch: ["question", "question"] } });
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    // It does what it is asked, and loses the first answer to a start.
    let lost = 0;
    const lossy = between(port, async (pass) => {
      const answer = await pass();
      return answer.ok && !lost++ ? new Response("gone", { status: 502 }) : answer;
    });
    write(w.scenario, { "gh-auth": "The token is invalid." });
    const page = browse(w, lossy);
    await page.open(pathOf(link));
    await page.wait("No threads yet");
    await page.click(/link "New request"/);
    await page.type(/textbox "What do you want\?"/, "Sort films by rating");
    await page.click(/button "Start"/);
    const refused = await page.wait("Not started: gh can't use GitHub.");
    expect(refused).toContain('value="Sort films by rating"');

    rmSync(join(w.scenario, "gh-auth"));
    await page.click(/button "Start"/);
    await page.wait("Not started: no connection.");
    expect(lost).toBe(1);
    await page.click(/button "Start"/);
    expect(await page.wait("Delete the old scores too?")).toContain("path: /threads/sort-films-by-rating\n");
    expect(readdirSync(join(w.home, "features"))).toEqual(["sort-films-by-rating"]);
    // The next request starts empty.
    await page.click(/link "Back"/);
    await page.click(/link "New request"/);
    expect(await page.look()).not.toContain('value="Sort films by rating"');
  });

  test("keeps what is being typed when the thread ends, and takes it along into a new request", async () => {
    const w = world({ scenario: { dispatch: ["question"] } });
    await w.feature();
    const feat = w.state();
    const save = (name: string, more: object) =>
      write(w.home, { [`features/${name}/state.json`]: JSON.stringify({ ...feat, name, ...more }) });
    save("other", {});
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    const page = browse(w, port);
    await page.open(pathOf(link));
    await page.open("/threads/feat");
    await page.wait("Type your answer");
    await page.type(/textbox "Type your answer"/, "Also show the year");
    await w.cli(["cancel", "feat"]);
    const ended = await page.wait("Not sent: this thread has ended. New request takes it along.");
    expect(ended).toContain("Also show the year");
    expect(ended).toMatch(/link "New request" focused/);
    expect(await page.click(/link "New request"/)).toContain('value="Also show the year"');
    expect(await page.open("/threads/feat")).not.toContain("Also show the year");

    // What is in the request already stays, and so does the unsent text.
    await page.open("/threads/other");
    await page.wait("Type your answer");
    await page.type(/textbox "Type your answer"/, "Hide the scores");
    save("other", { status: "cancelled" });
    expect(await page.wait("Not sent: this thread has ended.")).not.toContain("takes it along");
    expect(await page.click(/link "New request"/)).toContain('value="Also show the year"');
    expect(await page.open("/threads/other")).toContain("Hide the scores");
    expect(await page.click(/button "Remove"/)).not.toContain("Hide the scores");
    expect(await page.open("/threads/other")).not.toContain("Hide the scores");
  });

  test("a start leaves alone what was typed since, and tells later why it failed", async () => {
    const w = world({ scenario: { dispatch: ["question", "question"] } });
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    let held = Promise.withResolvers<void>();
    const slow = between(port, async (pass) => {
      await held.promise;
      return pass();
    });
    const page = browse(w, slow);
    const field = /textbox "What do you want\?"/;
    await page.open(pathOf(link));
    await page.wait("No threads yet");
    await page.click(/link "New request"/);
    await page.type(field, "Sort films by rating");
    await page.click(/button "Start"/);
    await page.wait('button "Starting"');
    await page.click(/link "Back"/);
    expect(await page.click(/link "New request"/)).toContain("Starting “Sort films by rating”");
    await page.type(field, "Show the poster");
    held.resolve();
    const stayed = await page.wait("Starting “", "phone", { gone: true });
    expect(existsSync(join(w.home, "features", "sort-films-by-rating"))).toBe(true);
    expect(stayed).toMatch(/path: \/projects\/[0-9a-f]{16}\/new\n/);
    expect(stayed).toContain('value="Show the poster"');
    expect(await page.open(/path: (\S+)/.exec(stayed)![1]!)).toContain('value="Show the poster"');

    held = Promise.withResolvers();
    write(w.scenario, { "gh-auth": "The token is invalid." });
    await page.click(/button "Start"/);
    await page.wait('button "Starting"');
    await page.click(/link "Back"/);
    held.resolve();
    await Bun.sleep(3000);
    await page.click(/link "New request"/);
    expect(await page.wait("Not started: gh can't use GitHub.")).toContain('value="Show the poster"');
  });

  test("a message leaves alone what another tab stored since", async () => {
    const w = world({ scenario: { dispatch: ["question"], build: [{ gate: "g" }] } });
    await w.feature();
    const clone = copyOf(w, { packages: true });
    // Stands for the other tab: like there, this page isn't told.
    const stores = `addEventListener("keydown", (e) => e.key === "End" && localStorage.setItem("draft:feat", '{"text":"from the other tab"}'));`;
    const index = join(clone, "app", "page", "index.tsx");
    write(clone, { "app/page/index.tsx": readFileSync(index, "utf8") + stores });
    const { link, port } = await app(w, clone);
    const page = browse(w, port);
    await page.open(pathOf(link));
    await page.open("/threads/feat");
    await page.wait("Type your answer");
    await page.type(/textbox "Type your answer"/, "No, keep them");
    await page.press("End");
    await page.press("Enter");
    expect(await page.wait("Will do: the new way")).not.toContain("from the other tab");
    expect(await page.open("/threads/feat")).toContain('value="from the other tab"');
  });

  test("says why a message or start was refused, with a way on", async () => {
    const w = world({ scenario: { dispatch: ["question"], build: [{ gate: "g" }] } });
    await w.feature();
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    let how: "long" | "out" | "well" = "long";
    const refusing = between(port, (pass, body) =>
      how === "long" ? pass({ body: body + " ".repeat(1_100_000) }) : how === "out" ? pass({ cookie: "" }) : pass(),
    );
    const page = browse(w, refusing);
    const field = /textbox "Type your answer"/;
    await page.open(pathOf(link));
    await page.wait('link "feat');
    await page.click(/link "New request"/);
    await page.type(/textbox "What do you want\?"/, "Sort films by rating");
    await page.click(/button "Start"/);
    expect(await page.wait("Not started: it is too long.")).toContain('value="Sort films by rating"');

    await page.open("/threads/feat");
    await page.wait("Type your answer");
    await page.type(field, "No, keep them", "phone", true);
    expect(await page.wait("Not sent: it is too long.")).toContain('value="No, keep them"');

    how = "out";
    await page.type(field, "Yes", "phone", true);
    const out = await page.wait("Not sent: this browser is not logged in. Open the page again with: lazyass app");
    expect(out).toContain('button "Send again"');
    const removed = await page.click(/button "Remove"/);
    expect(removed).not.toMatch(/Not sent|"You: "[^]*Yes/);
    expect(removed).toMatch(/heading "feat" focused/);

    await page.type(field, "No, keep them", "phone", true);
    await page.wait("not logged in");
    how = "well";
    expect(await page.click(/button "Send again"/)).toMatch(/heading "feat" focused/);
    await page.wait("Will do: the new way");
    expect(w.state().messages.map((m: any) => m.words)).toEqual(["No, keep them"]);
  });

  test("follows what happens elsewhere while the user answers, opens the menu or is asked about cancelling", async () => {
    const w = world({ scenario: { dispatch: ["question"], build: [{ gate: "g" }] } });
    await w.feature();
    const waiting = w.state();
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    const page = browse(w, port);
    await page.open(pathOf(link));
    await page.open("/threads/feat");
    await page.wait("Type your answer");
    await page.type(/textbox "Type your answer"/, "Yes, delete them");
    await w.cli(["steer", "feat", "No, keep them"]);
    await page.wait("The question was answered already. This would ask for a change.");
    expect(await page.press("Enter")).toMatch(/button "Send anyway" focused/);
    expect(w.state().messages ?? []).toHaveLength(1);
    await page.press("Enter");
    await page.wait("answered already", "phone", { gone: true });
    await w.atGate("g");

    expect(await page.click(/"More"/)).toContain('button "Pause"');
    await w.cli(["pause", "feat"]);
    expect(await page.wait("It pauses as soon as this step is done.")).toMatch(/"More".*expanded=false/);

    const url = "https://github.example/pr/1";
    const say = (state: string) =>
      write(w.home, { "features/ready/pull-request.json": JSON.stringify({ url, state, mergedAt: 1 }) });
    write(w.home, {
      "features/ready/state.json": JSON.stringify({ ...waiting, name: "ready", status: "done", prUrl: url }),
      "worktrees/ready/.git": "",
    });
    say("open");
    write(w.scenario, { "pr.json": JSON.stringify({ state: "OPEN", headRefOid: "1".repeat(40) }) });
    await page.open("/threads/ready");
    await page.wait("Ready to merge");
    await page.click(/"More"/);
    expect(await page.click(/button "Cancel thread"/)).toContain('dialog "Cancel ready?"');
    say("merged");
    const merged = await page.wait("This is merged");
    expect(merged).not.toMatch(/dialog|"More"/);
    expect(merged).toMatch(/heading "ready" focused/);
  });

  test("shows the project of the first thread, and offers a new request where a thread takes no message", async () => {
    const w = world();
    const other = join(w.root, "a-pantry"); // the first one by name
    write(other, { "lazyass.toml": 'check = ["true"]\n' });
    Bun.spawnSync(["git", "init", "-q", other]);
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    const page = browse(w, port);
    await page.open(pathOf(link));
    expect(await page.wait("No threads yet")).toContain('link "Project: a-pantry"');
    write(w.scenario, { "pr.json": JSON.stringify({ state: "OPEN", headRefOid: "1".repeat(40) }) });
    await w.feature();
    expect(await page.wait('link "feat')).toContain('link "Project: project"');

    await page.click(/link "feat/);
    const done = await page.wait("so a change is a new request.");
    expect(done).toContain('link "New request"');
    expect(done).not.toContain("textbox");
    await page.click(/"More"/);
    await page.click(/button "Update from main"/);
    expect(await page.wait("Not updated: there is nothing new")).not.toContain('button "Try again"');
  });

  test("changes project from a list that closes with Escape, and goes back", async () => {
    const w = world({ scenario: { dispatch: ["question"] } });
    await w.feature();
    const other = join(w.root, "pantry");
    write(other, { "lazyass.toml": 'check = ["true"]\n' });
    Bun.spawnSync(["git", "init", "-q", other]);
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    const page = browse(w, port);
    await page.open(pathOf(link));
    await page.wait("feat");
    expect(await page.click(/link "Project: project/)).toMatch(/path: \/projects\/[0-9a-f]{16}\?projects\n/);
    // The projects come a little later than the threads. The focus is on the current one, not on the first.
    expect(await page.wait("pantry")).toMatch(/link "project .*focused/);
    expect(await page.press("Escape")).toMatch(/link "Project: project.*focused/);
    await page.click(/link "Project: project/);
    expect(await page.click(/link "pantry/)).toMatch(/path: \/projects\/[0-9a-f]{16}\n/);
    expect(await page.wait("No threads yet")).toContain("1 need you in other projects");
    expect(await page.problems()).toBe("None.");
  });

  test("stays with the project it shows, whatever happens in the others", async () => {
    const w = world({ scenario: { dispatch: ["question"] } });
    await w.feature();
    const other = join(w.root, "pantry");
    write(other, { "lazyass.toml": 'check = ["true"]\n' });
    Bun.spawnSync(["git", "init", "-q", other]);
    const feat = w.state();
    const save = (name: string, more: object) =>
      write(w.home, { [`features/${name}/state.json`]: JSON.stringify({ ...feat, name, ...more }) });
    save("shopping-list", { project: other, status: "cancelled" });
    await Bun.sleep(20); // so that this one is newer
    save("feat", {});
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    const page = browse(w, port);
    await page.open(pathOf(link));
    expect(await page.wait('link "feat')).not.toContain("in other projects");

    save("shopping-list", { project: other });
    const list = await page.wait("1 need you in other projects");
    expect(list).toContain('link "Project: project"');
    expect(list).toContain('link "feat');

    // Where the address names no project, too: the sidebar starts with the newest one, pantry.
    const desktop = { screen: "desktop", width: 1440, height: 900 };
    await page.open(pathOf(link), desktop);
    await page.open("/threads/gone", desktop);
    expect(await page.wait("No such thread", "desktop")).toContain('link "shopping-list');
    save("feat", { status: "cancelled" });
    expect(await page.wait("need you in other projects", "desktop", { gone: true })).toContain('link "shopping-list');
  });

  test("shows what agents and users wrote as text, with links for https only", async () => {
    const w = world({ scenario: { dispatch: ["question"] } });
    await w.feature();
    const question = [
      "Which of these?",
      "",
      "- see [the docs](https://example.com/docs)",
      "- or [run this](javascript:document.title='HACKED')",
      "- or [this one](http://example.com/)",
      "- or [**two** `words`](https://example.com/a_(b)), or (https://example.com/c_(d)).",
      "",
      "<img src=x onerror=\"document.title='HACKED'\"> and **bold** words",
      "",
      `${">".repeat(5000)} deep`,
    ].join("\n");
    const state = { ...w.state(), request: "Do <b>this</b>", question };
    write(w.home, { "features/feat/state.json": JSON.stringify(state) });
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    const page = browse(w, port);
    await page.open(pathOf(link));
    await page.open("/threads/feat");
    const shown = await page.wait('heading "Which of these?"');
    expect(shown).toContain('link "the docs"');
    expect(shown).toContain('link "two words"');
    expect(shown).toContain('link "https://example.com/c_(d)"');
    expect(shown).not.toMatch(/link "(run this|this one)"/);
    expect(shown).toContain("Do <b>this</b>");
    expect(shown).toContain("<img src=x onerror=");
    expect(shown).not.toContain("**");
    expect(shown).not.toContain("title: HACKED");
    expect(await page.problems()).toBe("None.");
  });

  test("has a screen for no project, no thread and no connection, and connects again", async () => {
    const w = world();
    const config = readFileSync(join(w.project, "lazyass.toml"), "utf8");
    rmSync(join(w.project, "lazyass.toml"));
    const clone = copyOf(w, { packages: true });
    const first = await app(w, clone);
    const page = browse(w, first.port);
    await page.open(pathOf(first.link));
    expect(await page.wait("No projects yet")).toContain("connect this project to the factory");
    write(w.project, { "lazyass.toml": config });
    await page.open("/");
    await page.wait("No threads yet");
    expect(await page.problems()).toBe("None.");

    await first.stop();
    expect(await page.wait("No connection.")).toContain('button "Try again"');
    await app(w, clone, first.port);
    await page.wait("No connection.", "phone", { gone: true });
    expect(await page.open("/nowhere")).toContain('heading "Nothing here"');
  });
});

test("without its packages the page says how to install them, and every other command works", async () => {
  const w = world();
  const clone = copyOf(w, { packages: false });
  const said = await w.cli(["app"], { clone });
  expect(said).toEqual({
    code: 1,
    out: "",
    err: `The page needs its packages first. Install them with: bun install --cwd "${join(clone, "app")}"`,
  });
  // One command after the other: they all start from the same file.
  expect((await w.cli(["start", "--name", "feat", "add the feature"], { clone })).code).toBe(0);
  expect((await w.cli(["status", "feat", "--wait"], { clone })).out).toStartWith("[feat] done:");
  for (const args of [["status"], ["pause", "feat"], ["resume", "feat"], ["cancel", "feat"], ["clean"]])
    expect([args, (await w.cli(args, { clone })).code]).toEqual([args, 0]);
});

test("a second start opens the page that is there, and never gives the key to another program", async () => {
  const w = world();
  const clone = copyOf(w, { packages: true });
  const first = await app(w, clone);
  expect(first.out()).toContain(`http://127.0.0.1:${first.port}\n`);
  expect(first.out()).not.toContain("key=");
  // No screen without the key.
  expect((await fetch(`http://127.0.0.1:${first.port}/threads/feat`)).status).toBe(401);

  first.catcher.forget();
  const start = (port: number, env: Record<string, string> = {}) =>
    w.cli(["app", "--port", String(port)], { clone, env: { BROWSER: first.catcher.path, ...env } });
  const again = await start(first.port);
  expect(again).toEqual({ code: 0, out: `It already runs at http://127.0.0.1:${first.port}`, err: "" });
  expect(first.catcher.link()).toBe(first.link.href);
  const noBrowser = await start(first.port, { BROWSER: join(w.root, "none") });
  expect(noBrowser.out).toEndWith(`No browser could be opened. Open this link yourself:\n${first.link.href}`);

  await first.stop();
  first.catcher.forget();
  let asked = 0;
  const other = Bun.serve({ hostname: "127.0.0.1", port: first.port, fetch: () => (asked++, new Response("hello")) });
  try {
    const refused = await start(first.port);
    expect(refused.code).toBe(1);
    expect(refused.err).toBe(`Another program uses port ${first.port}. Choose one with: lazyass app --port <n>`);
    expect(asked).toBe(0);
    expect(first.catcher.link()).toBeUndefined();
  } finally {
    await other.stop(true);
  }
  for (const port of ["x", "70000", "-1"])
    expect((await w.cli(["app", `--port=${port}`], { clone })).err).toBe("--port needs a number up to 65535.");
});

const system = (file: string) => (existsSync(file) ? Number(readFileSync(file, "utf8")) : 0);
const hasForbiddenPorts = system("/proc/sys/net/ipv4/ip_unprivileged_port_start") > 80 && process.getuid?.() !== 0;
test.skipIf(!hasForbiddenPorts)("a port that isn't allowed says what to do", async () => {
  const w = world();
  const said = await w.cli(["app", "--port", "80"], { clone: copyOf(w, { packages: true }) });
  expect(said).toEqual({
    code: 1,
    out: "",
    err: "This computer doesn't allow port 80. Choose another one with: lazyass app --port <n>",
  });
});
