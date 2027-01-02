// `lazyass app`: the real command, and its page in an installed Chromium.
import { afterAll, afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { findBrowser } from "../src/app-checks/chromium.ts";
import { killTree } from "../src/process.ts";
import { cleanup, CONFIG, REPO, until, world, write } from "./helpers.ts";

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

/** What `BROWSER` is set to: it writes down the link it is given, or the one in the file it is given. */
function linkCatcher(w: World) {
  const file = join(w.root, "link");
  const windows = process.platform === "win32";
  const path = join(w.root, windows ? "open.cmd" : "open.sh");
  write(
    w.root,
    windows
      ? { "open.cmd": `@echo %*> "${file}"\r\n` }
      : { "open.sh": `#!/bin/sh\necho "$1" > "${file}.arg"; cat "$1" > "${file}"\n` },
  );
  chmodSync(path, 0o755);
  const link = () =>
    existsSync(file) ? /http:[^\s"]*ticket=[0-9a-f]{64}/.exec(readFileSync(file, "utf8"))?.[0] : undefined;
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
  const opened = await until(catcher.link);
  // The link works once. A test with several browsers lets each of them in with the key.
  const link = new URL(`/?key=${readFileSync(join(w.home, "key"), "utf8")}`, opened);
  return {
    link,
    opened,
    port: Number(link.port),
    pid: p.pid,
    out: () => readFileSync(join(w.root, "app.out"), "utf8"),
    stop,
    catcher,
  };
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
  /** Looks again until it is there: a slow computer may still be loading the threads. */
  const refOf = async (name: RegExp, screen: string) => {
    let page = "";
    const find = async () => {
      page = await call("look", { screen });
      const line = page.split("\n").find((l) => name.test(l) && l.includes("[ref="));
      return line && /\[ref=(e\d+)\]/.exec(line)![1];
    };
    return until(find, 30_000).catch((e: unknown) => {
      throw new Error(`No ${name} in:\n${page}`, { cause: e });
    });
  };
  return {
    /** The threads come on their own, after the page has loaded. */
    open: async (path: string, on: { screen: string; [more: string]: unknown } = PHONE) => {
      await call("open", { ...on, path });
      return call("wait", { screen: on.screen, text: "Loading your threads", seconds: 30, gone: true });
    },
    wait: (text: string, screen = "phone", more: object = {}) => call("wait", { screen, text, seconds: 30, ...more }),
    press: (key: string, screen = "phone") => call("press", { screen, key }),
    problems: () => call("problems"),
    /** Clicks what has this name in the page as it is now. */
    click: async (name: RegExp, screen = "phone") => {
      return call("click", { screen, ref: await refOf(name, screen) });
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
      call("type", { screen, ref: await refOf(name, screen), text, submit }),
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
const [ANSWER, WANT, START] = [".composer input", "#want", ".request button[type=submit]"];
/** Real tabs of one browser, wide enough for the sidebar. The Verifier's browser gives each screen storage of its own. */
async function tabs(w: World, port: number) {
  const profile = join(w.root, "tabs");
  const flags = ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--window-size=1440,900"];
  const quiet = [
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--no-proxy-server",
  ];
  const p = Bun.spawn([findBrowser(), ...flags, ...quiet, "about:blank"], {
    stdio: ["ignore", "ignore", "ignore"],
    windowsHide: true,
  });
  running.push({
    stop: async () => {
      await killTree(p.pid);
      await p.exited;
    },
  });
  const file = join(profile, "DevToolsActivePort");
  const at = `http://127.0.0.1:${await until(() => existsSync(file) && readFileSync(file, "utf8").split("\n")[1] && readFileSync(file, "utf8").split("\n")[0])}/json`;
  type Target = { id: string; type: string; webSocketDebuggerUrl: string };
  const targets = async () => ((await (await fetch(`${at}/list`)).json()) as Target[]).filter((t) => t.type === "page");

  async function control({ webSocketDebuggerUrl }: Target) {
    const socket = new WebSocket(webSocketDebuggerUrl);
    const answers = new Map<number, any>();
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(String(data));
      answers.set(message.id, message);
    };
    await until(() => socket.readyState === WebSocket.OPEN);
    let id = 0;
    async function send(method: string, params: object = {}) {
      const n = ++id;
      socket.send(JSON.stringify({ id: n, method, params }));
      const { result, error } = await until(() => answers.get(n));
      if (error || result.exceptionDetails) throw new Error(JSON.stringify(error ?? result.exceptionDetails));
      return result;
    }
    const run = async <T>(expression: string): Promise<T> => {
      const o = { expression, awaitPromise: true, returnByValue: true, userGesture: true };
      return (await send("Runtime.evaluate", o)).result.value;
    };
    const text = () => run<string>("document.body?.innerText ?? ''");
    const wait = async (wanted: string) => {
      await send("Page.bringToFront"); // one in the background has no live updates
      try {
        await until(async () => (await text()).includes(wanted), 30_000);
      } catch {
        throw new Error(`No "${wanted}" in:\n${await text()}`);
      }
    };
    const there = (selector: string) =>
      until(() => run(`!!document.querySelector(${JSON.stringify(selector)})`), 30_000);
    const loaded = () => there("main h1, main h2");
    return {
      run,
      text,
      wait,
      go: async (path: string) => {
        await send("Page.navigate", { url: new URL(path, `http://127.0.0.1:${port}`).href });
        await until(() => run(`document.readyState === "complete" && location.href !== "about:blank"`));
        await loaded();
      },
      reload: async () => {
        await run("window.isOld = true");
        await send("Page.reload");
        await until(() => run("!window.isOld"));
        await loaded();
      },
      click: async (selector: string) => {
        await there(selector);
        await run(`document.querySelector(${JSON.stringify(selector)}).click()`);
      },
      type: async (selector: string, words: string) => {
        await there(selector);
        await run(`document.querySelector(${JSON.stringify(selector)}).select()`);
        await send("Input.insertText", { text: words });
      },
      buildOn: (name: string) =>
        run(`(() => {
          const list = document.querySelector("select");
          list.value = "${name}";
          list.dispatchEvent(new Event("change", { bubbles: true }));
        })()`),
      /** Longer than it takes to empty the field. */
      hold: async (key: string, selector: string) => {
        await run(`document.querySelector(${JSON.stringify(selector)}).focus()`);
        const o = { type: "rawKeyDown", key, code: key, windowsVirtualKeyCode: 8 };
        for (let i = 0; i < 40; i++) await send("Input.dispatchKeyEvent", { ...o, autoRepeat: i > 0 });
        await send("Input.dispatchKeyEvent", { ...o, type: "keyUp" });
      },
      value: async (selector: string) => {
        await there(selector);
        return run<string>(`document.querySelector(${JSON.stringify(selector)}).value`);
      },
      /** What "Duplicate" in the browser makes: like there, the new tab gets a copy of what this one has stored. */
      copy: async () => {
        const before = (await targets()).map((t) => t.id);
        await run("void window.open(location.href)");
        const opened = await until(async () => (await targets()).find((t) => !before.includes(t.id)));
        const tab = await control(opened);
        await until(() => tab.run(`document.readyState === "complete" && location.href !== "about:blank"`));
        await tab.value(await run(`document.querySelector("#want") ? "#want" : ".composer input"`));
        return tab;
      },
    };
  }
  return async (path: string) => {
    const tab = await control((await (await fetch(`${at}/new?about:blank`, { method: "PUT" })).json()) as Target);
    await tab.go(path);
    return tab;
  };
}
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const PHONE = { screen: "phone", width: 390, height: 844, touch: true };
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

    const second = await app(w, clone, first.port);
    await page.wait("this browser is not logged in anymore");
    await page.open(pathOf(second.link));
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

  test("an open tab goes on, with what was typed, once the browser is let in again after a new start", async () => {
    const w = world({ scenario: { dispatch: ["question"] } });
    await w.feature();
    const clone = copyOf(w, { packages: true });
    const first = await app(w, clone);
    const open = await tabs(w, first.port);
    const tab = await open(pathOf(first.link));
    await tab.go("/threads/feat");
    await tab.type(ANSWER, "No, keep them");
    await first.stop();
    await tab.wait("No connection.");
    const second = await app(w, clone, first.port);
    await tab.wait("Run lazyass app in a terminal");
    // What the system's browser is really given.
    const other = await open(
      process.platform === "win32" ? second.opened : `file://${readFileSync(join(w.root, "link.arg"), "utf8")}`,
    );
    expect(await other.run("location.search")).toBe("");
    await tab.wait("Has a question"); // in front again, where it has live updates
    await until(async () => !(await tab.text()).includes("lazyass app"), 30_000);
    expect(await tab.value(ANSWER)).toBe("No, keep them");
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
    await page.wait("No answer came, so this may have started. Starting it again makes no second one.");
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

  test("keeps the text of each tab apart, whichever sends first", async () => {
    const w = world({ scenario: { dispatch: ["question", "question"], build: [{ gate: "g" }] } });
    await w.feature();
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    let held = Promise.withResolvers<void>();
    held.resolve();
    const slow = between(port, async (pass) => {
      await held.promise;
      return pass();
    });
    const open = await tabs(w, slow);
    const one = await open(pathOf(link));
    await one.wait("feat");
    const two = await open("/threads/feat");
    await one.go("/threads/feat");

    await two.type(ANSWER, "Wish of tab two");
    await one.type(ANSWER, "Wish of tab one");
    await one.click(".composer button");
    await one.wait("Will do: the new way");
    await two.reload();
    expect(await two.value(ANSWER)).toBe("Wish of tab two");
    await one.type(ANSWER, "Another of tab one");
    await two.click(".composer button"); // the question was answered meanwhile
    await two.click(".foot .notice button");
    await two.wait("Wish of tab two");
    await one.reload();
    expect(await one.value(ANSWER)).toBe("Another of tab one");

    const path = await one.run<string>(`document.querySelector(".side a.act").pathname`);
    await Promise.all([one.go(path), two.go(path)]);
    await two.type(WANT, "Request of tab two");
    await one.type(WANT, "Request of tab one");
    held = Promise.withResolvers();
    write(w.scenario, { "gh-auth": "The token is invalid." });
    await one.click(START);
    await one.wait("Starting");
    // Another tab that opens the screen meanwhile takes nothing over.
    const three = await open(path);
    expect(await three.value(WANT)).toBe("");
    held.resolve();
    await one.wait("Not started: gh can't use GitHub.");
    await Promise.all([one, two, three].map((tab) => tab.reload()));
    expect(await one.value(WANT)).toBe("Request of tab one");
    expect(await two.value(WANT)).toBe("Request of tab two");
    expect(await three.value(WANT)).toBe("");

    // While another one is typed it waits. Emptying the field doesn't bring it back, else a held Backspace deletes it.
    held = Promise.withResolvers();
    await one.click(START);
    await one.wait("Starting");
    await one.click(".side .tree a.row");
    await one.click(".side a.act");
    await one.type(WANT, "Hide the scores");
    held.resolve();
    await one.wait("It comes back here after this one.");
    await one.hold("Backspace", WANT);
    expect(await one.value(WANT)).toBe("");
    await one.click(".foot .notice button");
    expect(await one.value(WANT)).toBe("Request of tab one");
    expect(await one.run<string>("document.activeElement.id")).toBe("want");
    await one.hold("Backspace", WANT);
    expect(await one.text()).not.toContain("Request of tab one");
    await one.type(WANT, "Request of tab one");

    rmSync(join(w.scenario, "gh-auth"));
    await one.click(START);
    await one.wait("Delete the old scores too?");
    await two.reload();
    expect(await two.value(WANT)).toBe("Request of tab two");
  });

  test("sends and starts once from a tab and its copy, also when the page is reloaded meanwhile", async () => {
    const w = world({ scenario: { dispatch: ["question", "question"], build: [{ gate: "g" }] } });
    await w.feature();
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    let held = Promise.withResolvers<void>();
    held.resolve();
    const slow = between(port, async (pass) => {
      await held.promise;
      return pass();
    });
    const open = await tabs(w, slow);
    const one = await open(pathOf(link));
    await one.wait("feat");
    await one.go("/threads/feat");
    await one.type(ANSWER, "No, keep them");
    const copy = await one.copy();
    expect(await copy.value(ANSWER)).toBe("No, keep them");
    await Promise.all([one, copy].map((tab) => tab.click(".composer button")));
    for (const tab of [one, copy]) await tab.wait("Will do: the new way");
    expect(w.state().messages.map((m: any) => m.words)).toEqual(["No, keep them"]);

    const path = await one.run<string>(`document.querySelector(".side a.act").pathname`);
    await one.go(path);
    await one.type(WANT, "Sort films by rating");
    const before = await one.copy();
    held = Promise.withResolvers();
    await one.click(START);
    await one.wait("Starting");
    const during = await one.copy();
    await one.reload();
    for (const tab of [one, during]) {
      expect(await tab.value(WANT)).toBe("Sort films by rating");
      expect(await tab.text()).toMatch(/this may have started\. Starting it again makes no second one\./);
      expect(await tab.text()).not.toContain("Not started");
    }
    held.resolve();
    for (const tab of [one, during, before]) {
      await tab.click(START);
      await tab.wait("Delete the old scores too?");
    }
    expect(readdirSync(join(w.home, "features")).sort()).toEqual(["feat", "sort-films-by-rating"]);
  });

  test("says that a start may have worked when the page was reloaded before the answer", async () => {
    const w = world({ scenario: { dispatch: ["question", "question"] } });
    await w.feature();
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    // The server has started the thread, but its answer never gets to the page.
    const silent = between(port, async (pass) => {
      await pass();
      return new Promise<Response>(() => {});
    });
    const tab = await (await tabs(w, silent))(pathOf(link));
    await tab.wait("feat");
    await tab.click(".side a.act");
    await tab.type(WANT, "Sort films by rating");
    await tab.buildOn("feat");
    await tab.click(START);
    await until(() => existsSync(join(w.home, "features", "sort-films-by-rating")), 30_000);
    await tab.reload();
    expect(await tab.value(WANT)).toBe("Sort films by rating");
    await tab.wait("No answer came, so this may have started. Starting it again makes no second one.");
    await tab.reload(); // it is in the field now, and that is still so
    await tab.wait("Starting it again makes no second one.");
    const changed = "No answer came, so this may have started. Changed like this, it starts another one.";
    await tab.type(WANT, "Sort films by year");
    await tab.wait(changed);
    expect(await tab.text()).not.toContain("makes no second one");
    await tab.type(WANT, "Sort films by rating");
    await tab.wait("Starting it again makes no second one.");
    await w.cli(["cancel", "feat"]);
    await tab.wait("This builds on feat, which has ended.");
    await tab.run(`[...document.querySelectorAll(".notice button")].at(-1).click()`);
    await tab.wait(changed);
  });

  test("says that the thread to build on has ended, and never starts the request twice for it", async () => {
    const w = world({ scenario: { dispatch: ["question", "question", "question"] } });
    await w.feature();
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    let lost = 0;
    const lossy = between(port, async (pass) => {
      const answer = await pass();
      return answer.ok && !lost++ ? new Response("gone", { status: 502 }) : answer;
    });
    const tab = await (await tabs(w, lossy))(pathOf(link));
    await tab.wait("feat");
    await tab.click(".side a.act");
    await tab.type(WANT, "Sort films by rating");
    await tab.buildOn("feat");
    await tab.click(START);
    await tab.wait("No answer came, so this may have started. Starting it again makes no second one.");
    await w.cli(["cancel", "feat"]);
    await tab.wait("This builds on feat, which has ended.");
    expect(await tab.value("select")).toBe("feat");
    await tab.click(START);
    await tab.wait("Delete the old scores too?");
    expect(readdirSync(join(w.home, "features")).sort()).toEqual(["feat", "sort-films-by-rating"]);

    // Another one is refused, until the user lets go of the ended thread.
    const thread = await tab.run<string>("location.pathname");
    await tab.type(ANSWER, "x".repeat(6000));
    await tab.click(".side a.act");
    await tab.type(WANT, "Show the poster");
    await tab.buildOn("sort-films-by-rating");
    await w.cli(["cancel", "sort-films-by-rating"]);
    await tab.wait("This builds on sort-films-by-rating, which has ended.");
    await tab.click(START);
    await tab.wait("Not started: the thread it builds on can't be used.");
    await tab.click(".foot .notice button");
    expect(await tab.text()).not.toMatch(/which has ended|can't be used/);
    expect(await tab.value("select")).toBe("");
    await tab.type(WANT, "");

    // The unsent text of a thread that has ended goes along with the button in the sidebar too.
    await tab.go(thread);
    await tab.wait("Not sent: this thread has ended. New request takes it along.");
    expect(await tab.text()).toContain("Only the beginning is shown. All of it is kept.");
    await tab.click(".side a.act");
    expect(await tab.value(WANT)).toBe("x".repeat(6000));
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
    expect(await page.wait("Not sent: it is too long.")).not.toContain('value="No, keep them"');
    // It comes back with the button, or when the screen opens, and not because the field is empty.
    await page.type(field, "Yes");
    expect(await page.type(field, "")).not.toContain('value="No, keep them"');
    expect(await page.click(/button "Bring it back"/)).toMatch(/textbox "Type your answer".*focused/);
    expect(await page.look()).toContain('value="No, keep them"');
    await page.press("Enter");
    await page.wait('button "Bring it back"');
    await page.click(/link "Back"/);
    await page.click(/link "feat/);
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

  test("takes a message that was too long along into a new request when the thread ends", async () => {
    const w = world({ scenario: { dispatch: ["question"] } });
    await w.feature();
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    const tab = await (await tabs(w, port))(pathOf(link));
    await tab.wait("feat");
    await tab.go("/threads/feat");
    const long = "x".repeat(1_100_000);
    await tab.type(ANSWER, long);
    await tab.click(".composer button");
    await tab.wait("Bring it back");
    await tab.reload();
    await tab.wait("Not sent: it is too long.");
    await w.cli(["cancel", "feat"]);
    await tab.wait("Not sent: this thread has ended. New request takes it along.");
    await tab.click(".side a.act");
    expect((await tab.value(WANT)) === long).toBe(true);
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
    // Only the one of the command, whether it is handled yet or not.
    expect(readdirSync(join(w.home, "features", "feat", "messages"))).toHaveLength(1);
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

  test("keeps the question with its answer, and says when a message is read", async () => {
    const work = { gate: "g", write: { "feature.txt": "done" }, commit: true };
    const w = world({ scenario: { dispatch: ["question"], build: [work], reply: ["change", { gate: "r" }] } });
    await w.feature();
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    const page = browse(w, port);
    await page.open(pathOf(link));
    await page.open("/threads/feat");
    await page.type(/textbox "Type your answer"/, "No, keep them", "phone", true);
    const inOrder = /Dispatcher[^]*Delete the old scores too\?[^]*No, keep them[^]*Will do: the new way/;
    expect(await page.wait("Will do: the new way")).toMatch(inOrder);
    await w.atGate("g");
    const reloaded = await page.open("/threads/feat");
    expect(reloaded).toMatch(inOrder);
    expect(reloaded.split("Delete the old scores too?")).toHaveLength(2);
    expect(reloaded).not.toContain("This is read");

    await page.type(/textbox "Ask for a change"/, "And make it blue", "phone", true);
    await w.atGate("r");
    expect(await page.wait("Reading this now.")).toContain("And make it blue");
    w.go("r"); // the Builder is still at its work
    await page.wait("Reading this now.", "phone", { gone: true });
    expect(await page.look()).toMatch(/And make it blue[^]*Will do: the new way/);
    w.go("g");
  });

  test("asks while the work goes on, takes the answer, and says when a usage limit holds a message up", async () => {
    const work = { gate: "g", write: { "feature.txt": "done" }, commit: true };
    const question =
      "question: Keep the old ones?\n\n1. Keep them (recommended)\n   Nothing is lost.\n2. Drop them\n   Less to show.";
    const w = world({ scenario: { build: [work], reply: [question, "change", { limit: 3_600_000 }] } });
    await w.cli(["start", "--name", "feat", "add the feature"]);
    await w.atGate("g");
    await w.cli(["steer", "feat", "--wait", "what about the old ones?"]);
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    const page = browse(w, port);
    await page.open(pathOf(link));
    await page.open("/threads/feat");
    const asked = await page.wait("I go on while you answer.");
    expect(asked).toContain("Has a question, still working");
    expect(asked.split("Keep the old ones?")).toHaveLength(2);
    expect(asked).toContain('heading "Building"');
    await page.click(/button "Keep them/);
    await page.click(/button "Send answer"/);
    const answered = await page.wait("Will do: the new way");
    expect(answered).toMatch(/Keep the old ones\?[^]*Keep them[^]*Will do: the new way/);
    expect(answered).not.toContain("Has a question");
    await page.type(/textbox "Ask for a change"/, "And make it blue", "phone", true);
    await page.wait("The usage limit of Claude is reached. This is read at");
  });

  const STARS = [
    "Can I turn your old ratings into stars?",
    "143 films are rated **1 to 10**.",
    "",
    "1. Turn them all into stars (recommended)",
    "   Changes 143 saved films.",
    "   Example: Night Ferry, 7 of 10, gets 3.5 stars.",
    "2. Only convert <b>while</b> [sorting](javascript:document.title='HACKED')",
    "   Changes nothing saved.",
    "3. Leave old films out",
    "   143 films go to the end.",
  ].join("\n");
  const asking = { dispatch: ["question"], question: STARS, build: [{ gate: "g" }] };
  const wordsOf = (w: World, name: string) => (w.state(name).messages ?? []).map((m: any) => m.words);

  test("answers a question with a tap, with a tap and a note, and with own words", async () => {
    const w = world();
    const names = ["tap", "note", "own"];
    await Promise.all(names.map((name) => w.own(name, { ...asking, title: "Sort films" }).start()));
    for (const name of names) await w.cli(["status", name, "--wait"]);
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    const page = browse(w, port);
    await page.open(pathOf(link));

    await page.open("/threads/tap");
    const asked = await page.wait('heading "Can I turn your old ratings into stars?"');
    expect(asked).toContain('group "Answers"');
    expect(asked).toMatch(
      /button "Turn them all into stars \(recommended\) Changes 143 saved films\. For example: Night Ferry, 7 of 10, gets 3\.5 stars\."/,
    );
    expect(asked).toContain('button "Only convert <b>while</b> [sorting](javascript:');
    expect(asked).not.toContain("**");
    expect(asked).toContain('textbox "Or type your own answer"');
    const picked = await page.click(/button "Turn them all into stars/);
    expect(picked).toMatch(/button "Turn them all into stars.*pressed/);
    expect(picked).toContain('textbox "Add a note, if you like"');
    await page.click(/button "Send answer"/);
    // The question with all of its answers stays above the one that was chosen.
    const sent = /Can I turn your old[^]*Leave old films out[^]*Turn them all into stars[^]*Will do: the new way/;
    expect(await page.wait("Will do: the new way")).toMatch(sent);
    expect(await page.open("/threads/tap")).toMatch(sent);
    expect(wordsOf(w, "tap")).toEqual(["Turn them all into stars"]);

    await page.open("/threads/note");
    await page.type(/textbox "Or type your own answer"/, "but keep the halves");
    await page.click(/button "Turn them all into stars/);
    // Another one takes its place, and the note stays, also after a reload.
    await page.click(/button "Leave old films out/);
    const noted = await page.open("/threads/note");
    expect(noted).toMatch(/button "Leave old films out.*pressed/);
    expect(noted).not.toMatch(/button "Turn them all into stars.*pressed=true/);
    expect(noted).toContain("but keep the halves");
    await page.click(/button "Send answer"/);
    await page.wait("Will do: the new way");
    expect(wordsOf(w, "note")).toEqual(["Leave old films out\nbut keep the halves"]);

    const on = "desktop";
    await page.open(pathOf(link), { screen: on, width: 1440, height: 900 });
    await page.open("/threads/own", { screen: on, width: 1440, height: 900 });
    await page.tabTo(/button "Leave old films out/, on);
    await page.press("Space", on);
    expect(await page.look(on)).toMatch(/button "Leave old films out.*pressed=true.*focused|focused.*pressed=true/);
    await page.press("Space", on); // once more takes it back
    await page.tabTo(/textbox "Or type your own answer"/, on);
    await page.type(/textbox "Or type your own answer"/, "Ask me next year", on, true);
    await page.wait("Will do: the new way", on);
    expect(wordsOf(w, "own")).toEqual(["Ask me next year"]);
    expect(await page.look(on)).not.toContain("title: HACKED");
    expect(await page.problems()).toBe("None.");
  });

  test("an answer that was tapped is not sent to another question, and can be taken out", async () => {
    const w = world({
      scenario: { ...asking, reply: [`question: ${STARS.replace("143 saved", "150 saved")}`, "change"] },
    });
    await w.feature();
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    const page = browse(w, port);
    await page.open(pathOf(link));
    await page.open("/threads/feat");
    await page.click(/button "Turn them all into stars/);
    await w.cli(["steer", "feat", "how many?"]);
    // The same words, but they lead to something else now.
    const other = await page.wait("There is another question now.");
    expect(other).toContain("Changes 150 saved films.");
    expect(other).not.toMatch(/button "Turn them.*pressed=true/);
    expect(await page.click(/button "Remove"/)).toMatch(/textbox "Or type your own answer".*focused/);
    await page.wait("There is another question now.", "phone", { gone: true });
    await page.click(/button "Turn them all into stars/);
    await page.press("Enter"); // the same button again: it is taken back
    expect(await page.look()).toContain('textbox "Or type your own answer"');
    await page.click(/button "Turn them all into stars/);
    await page.click(/button "Send answer"/);
    await page.wait("Will do: the new way");
    expect(wordsOf(w, "feat")).toEqual(["how many?", "Turn them all into stars"]);
  });

  test("takes back an answer with a note that was refused, as both", async () => {
    const w = world({ scenario: { ...asking, reply: ["change"] } });
    await w.feature();
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    let isLong = true;
    const refusing = between(port, (pass, body) => pass(isLong ? { body: body + " ".repeat(1_100_000) } : {}));
    const page = browse(w, refusing);
    await page.open(pathOf(link));
    await page.open("/threads/feat");
    await page.click(/button "Turn them all into stars/);
    await page.type(/textbox "Add a note, if you like"/, "but keep the halves");
    await page.click(/button "Send answer"/);
    await page.wait("Not sent: it is too long.");
    const both =
      /button "Turn them all into stars.*pressed=true[^]*textbox "Add a note, if you like".*value="but keep the halves"/;
    expect(await page.click(/button "Bring it back"/)).toMatch(both);
    // By itself too, when the screen opens again.
    await page.click(/button "Send answer"/);
    await page.wait('button "Bring it back"');
    expect(await page.open("/threads/feat")).toMatch(both);
    isLong = false;
    await page.click(/button "Send answer"/);
    await page.wait("Will do: the new way");
    expect(wordsOf(w, "feat")).toEqual(["Turn them all into stars\nbut keep the halves"]);
  });

  test("shows a question whose answers can't be read as text, and takes a typed answer", async () => {
    const w = world({ scenario: { ...asking, question: STARS.replace(" (recommended)", "") } });
    await w.feature();
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    const page = browse(w, port);
    await page.open(pathOf(link));
    await page.open("/threads/feat");
    const shown = await page.wait('heading "Can I turn your old ratings into stars?"');
    expect(shown).toContain("Leave old films out");
    expect(shown).not.toMatch(/button "Leave|group "Answers"|purple/);
    await page.type(/textbox "Type your answer"/, "Leave them", "phone", true);
    await page.wait("Will do: the new way");
    expect(wordsOf(w, "feat")).toEqual(["Leave them"]);
  });

  test("calls a thread by its title, and says which one when two have the same", async () => {
    const w = world();
    const bad = `<img src=x onerror="document.title='HACKED'"> [x](javascript:1)`;
    const build = [{ write: { "feature.txt": "no" }, commit: true, gate: "g" }];
    const all = { one: "Sort films", two: "sort films", odd: bad, long: "word ".repeat(100), tight: "W".repeat(80) };
    for (const [name, title] of Object.entries(all)) {
      const own = w.own(
        name,
        name.length === 3 && title !== bad ? { title, build } : { title, dispatch: ["question"] },
      );
      await own.start();
      if (name === "one" || name === "two") await own.atGate();
      else await own.run("status", name, "--wait");
    }
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    const page = browse(w, port);
    await page.open(pathOf(link));
    const list = await page.wait('link "Sort films (one)');
    expect(list).toContain('link "sort films (two)');
    expect(list).toContain('link "<img src=x onerror=');
    expect(list).toContain('link "long Has a question'); // too long, so its name

    await page.open("/threads/one");
    const one = await page.wait('heading "Sort films"');
    expect(one).toMatch(/link "sort films \(two\)"[^]*"changes"[^]*"some of the same files/);
    expect(await page.click(/link "sort films \(two\)"/)).toContain("path: /threads/two\n");
    await page.click(/"More"/);
    expect(await page.click(/button "Cancel thread"/)).toContain('dialog "Cancel sort films?"');
    await page.click(/button "Keep it"/);

    await page.open("/threads/odd");
    const odd = await page.wait('heading "<img src=x onerror=');
    expect(odd).not.toContain("title: HACKED");
    expect(await page.problems()).toBe("None.");

    const tab = await (await tabs(w, port))(pathOf(link));
    await tab.go("/threads/tight");
    await tab.wait("W".repeat(80));
    expect(await tab.run<string>("document.title")).toBe(`${"W".repeat(80)} · project`);
    expect(await tab.run<boolean>("document.documentElement.scrollWidth <= innerWidth")).toBe(true);
    await tab.click(".side a.act");
    await tab.wait("Builds on");
    const choices = await tab.run<string[]>("[...document.querySelectorAll('select option')].map((o) => o.text)");
    expect(choices).toContain("Sort films (one)");
    expect(choices).toContain("sort films (two)");
  });

  test("starts a request in Cyrillic, and calls it what the Dispatcher does", async () => {
    const w = world({ scenario: { title: "Филми по оценка", build: [{ gate: "g" }] } });
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    const page = browse(w, port);
    await page.open(pathOf(link));
    await page.click(/link "New request"/);
    await page.type(/textbox "What do you want\?"/, "Подреди филмите по оценка");
    await page.click(/button "Start"/);
    const shown = await page.wait('heading "Филми по оценка"');
    expect(shown).toMatch(/path: \/threads\/request-\d{8}-\d{6}\n/);
    expect(shown).toContain("Подреди филмите по оценка");
  });

  test("shows both of two questions in the same words, and keeps the open one of a cancelled thread", async () => {
    const question = "Delete the old scores too?";
    const w = world({
      scenario: {
        dispatch: ["feature", "question"],
        plan: [{ gate: "p" }, "spec problem: the list has no ratings"],
        reply: [`question: ${question} Recommended: no`, "change"],
      },
    });
    const wait = () => w.atRest();
    await w.cli(["start", "--name", "feat", "--recipe", "feature", "add the feature"]);
    await w.atGate("p");
    await w.cli(["steer", "feat", "hm"]);
    w.go("p");
    await wait();
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    const page = browse(w, port);
    await page.open(pathOf(link));
    await page.open("/threads/feat");
    expect((await page.wait(question)).split(question)).toHaveLength(2);
    await w.cli(["steer", "feat", "no"]);
    await wait();
    await page.wait("Will do: the new way");
    const both = /"hm"[^]*Delete the old[^]*"no"[^]*Will do[^]*Delete the old/;
    await until(async () => both.test(await page.look()));
    await w.cli(["cancel", "feat"]);
    const cancelled = await page.wait("Cancelled by you");
    expect(cancelled).toMatch(both);
    expect(cancelled.split(question)).toHaveLength(3);
  });

  test("keeps what was not sent to a thread that can be resumed, and sends it then", async () => {
    const work = { gate: "g", write: { "feature.txt": "done" }, commit: true };
    const w = world({ scenario: { build: [work] } });
    write(w.scenario, { "gh-fails": "" });
    await w.cli(["start", "--name", "feat", "add the feature"]);
    await w.atGate("g");
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    // The message arrives when the thread is stuck already.
    const slow = between(port, async (pass, body) => {
      await until(() => w.state().status !== "running" || existsSync(join(w.scenario, "at-gh")));
      return pass({ body });
    });
    const page = browse(w, slow);
    await page.open(pathOf(link));
    await page.open("/threads/feat");
    await page.type(/textbox "Ask for a change"/, "Make it blue", "phone", true);
    await page.type(/textbox "Ask for a change"/, "And bigger");
    w.go("g");
    const stuck = "Not sent: this thread is stuck. Resume it first.";
    await until(async () => (await page.look()).split(stuck).length === 3); // the message and the text in the field
    expect(await page.look()).not.toMatch(/has ended|takes it along|Send again/);

    rmSync(join(w.scenario, "gh-fails"));
    write(w.scenario, { "gh-gate": "" });
    await page.click(/button "Resume"/);
    await until(() => existsSync(join(w.scenario, "at-gh")));
    const running = await page.wait("Not sent: this thread took no messages then.");
    expect(running).toContain("And bigger");
    expect(running).not.toMatch(/has ended|is stuck/);
    await page.click(/button "Send again"/);
    await page.wait("Will do: the new way"); // read at once, during the handover
    rmSync(join(w.scenario, "gh-gate"));
    await until(() => w.state().status === "done");
    expect(w.state().messages).toMatchObject([
      { words: "Make it blue", reply: "Will do: the new way\n\nI'll do this after the current task." },
    ]);
  });

  test("resumes a thread that failed inside lazyass, and says at which step that was", async () => {
    const w = world({ scenario: { build: [{ delete: ["missing.txt"] }] } });
    expect(await w.feature()).toContain("missing.txt");
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    const page = browse(w, port);
    await page.open(pathOf(link));
    await page.open("/threads/feat");
    const stuck = await page.wait("The factory itself failed at this step: build, attempt 1");
    expect(stuck).not.toMatch(/missing\.txt|ENOENT/);
    expect(stuck).toContain("Once it goes on, you can ask for a change here.");
    await page.click(/button "Resume"/);
    // Only once it is done: the text field is there while it runs, too.
    await page.wait('link "Open pull request"');
    expect(w.state().status).toBe("done");
  });

  test("shows what the agent does now, at both widths, until that step is over", async () => {
    const long = `src/${"a-rather-long-folder-name/".repeat(4)}films.ts`;
    const tools = [
      { kind: "read", path: "check.ts", gate: "read" },
      { kind: "change", path: long, gate: "change" },
    ];
    const w = world({ scenario: { build: [{ tools, write: { "feature.txt": "done" }, commit: true }] } });
    const { port, link } = await app(w, copyOf(w, { packages: true }));
    await w.cli(["start", "--name", "feat", "add the feature"]);
    await w.atGate("read");
    const page = browse(w, port);
    await page.open(pathOf(link));
    await page.open("/threads/feat");
    await page.wait("check.ts");
    w.go("read");
    await page.wait("a-rather-long-folder-name/films.ts");
    const desktop = { screen: "desktop", width: 1440, height: 900 };
    await page.open(pathOf(link), desktop);
    await page.open("/threads/feat", desktop);
    await page.wait("films.ts", "desktop");
    w.go("change");
    await page.wait("films.ts", "phone", { gone: true });
    await w.cli(["status", "feat", "--wait"]);
    expect(await page.problems()).toBe("None.");
  });

  test("keeps the groups as the user left them", async () => {
    const w = world({ scenario: { dispatch: ["question"] } });
    await w.feature();
    write(w.home, {
      "features/old/state.json": JSON.stringify({
        ...w.state(),
        name: "old",
        status: "cancelled",
        question: undefined,
      }),
    });
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    const page = browse(w, port);
    for (const [on, size] of [
      ["phone", { width: 390, height: 844, touch: true }],
      ["desktop", { width: 1440, height: 900 }],
    ] as const) {
      await page.open(pathOf(link), { screen: on, ...size });
      expect(await page.wait("Finished", on)).not.toContain('link "old');
      await page.click(/heading "Finished"|"Finished/, on);
      await page.click(/"Your turn/, on);
      await page.click(/link "old/, on);
      await page.wait("Cancelled by you", on);
      if (on === "phone") await page.click(/link "Back"/);
      else await page.open("/", { screen: on, ...size });
      const back = await page.wait('link "old', on);
      expect(back).not.toContain('link "feat');
    }
  });

  test("shows the project of the first thread, and offers a new request where a thread takes no message", async () => {
    const w = world();
    const other = join(w.root, "a-pantry"); // the first one by name
    write(other, { ".lazyass/config.toml": 'check = ["true"]\n' });
    Bun.spawnSync(["git", "init", "-q", other]);
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    const page = browse(w, port);
    await page.open(pathOf(link));
    expect(await page.wait("No threads yet")).toContain('link "Project: a-pantry"');
    write(w.scenario, { "pr.json": JSON.stringify({ state: "OPEN", headRefOid: "1".repeat(40) }) });
    await w.feature();
    // Before that its row can still move to another group, which makes a new one.
    expect(await page.wait('link "feat Done"')).toContain('link "Project: project"');

    await page.click(/link "feat/);
    await page.wait('textbox "Ask for a change"');
    await page.click(/"More"/);
    await page.click(/button "Update from main"/);
    expect(await page.wait("Not updated: main has not moved.")).not.toContain('button "Try again"');
    const merged = { url: w.state().prUrl, state: "merged", mergedAt: 1 };
    write(w.home, { "features/feat/pull-request.json": JSON.stringify(merged) });
    const over = await page.wait("This is merged, so a change is a new thread.");
    expect(over).toContain('link "New request"');
    expect(over).not.toContain("textbox");
  });

  test("changes project from a list that closes with Escape, and goes back", async () => {
    const w = world({ scenario: { dispatch: ["question"] } });
    await w.feature();
    const other = join(w.root, "pantry");
    write(other, { ".lazyass/config.toml": 'check = ["true"]\n' });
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
    expect(await page.wait("No threads yet")).toContain("1 needs you in other projects");
    expect(await page.problems()).toBe("None.");
  });

  test("stays with the project it shows, whatever happens in the others", async () => {
    const w = world({ scenario: { dispatch: ["question"] } });
    await w.feature();
    const other = join(w.root, "pantry");
    write(other, { ".lazyass/config.toml": 'check = ["true"]\n' });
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
    const list = await page.wait("1 needs you in other projects");
    expect(list).toContain('link "Project: project"');
    expect(list).toContain('link "feat');

    // Where the address names no project, too: the sidebar starts with the newest one, pantry.
    const desktop = { screen: "desktop", width: 1440, height: 900 };
    await page.open(pathOf(link), desktop);
    await page.open("/threads/gone", desktop);
    expect(await page.wait("No such thread", "desktop")).toContain('link "shopping-list');
    save("feat", { status: "cancelled" });
    expect(await page.wait("needs you in other projects", "desktop", { gone: true })).toContain('link "shopping-list');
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

  /** A thread that is done, with two screenshots. Its pull request is open. */
  async function finished(w: World) {
    write(w.scenario, { "pr.json": JSON.stringify({ state: "OPEN", headRefOid: "1".repeat(40) }) });
    await w.feature();
    const spec = [
      "# Spec\n\n## Request\n> add the feature\n>\n> ## Goal\n> mine",
      "## Recipe\nfeature: more than one screen",
      "## Title\nReadable dates",
      "## Goal\nDates are written out.",
      "## Out of scope\nThe export.",
      "## Assumptions\n- The year only shows when it isn't this year.",
      "## Done when\n- [ ] The list shows 3 November",
    ].join("\n\n");
    const app = { sha: "1", passed: true, report: { tried: "- Opened the list.", broken: "None", untested: "None" } };
    const state = { ...w.state(), spec, app, prUrl: "https://github.example/pr/1" };
    const dir = join(w.home, "features", "feat");
    mkdirSync(join(dir, "screenshots"), { recursive: true });
    for (const file of ["a-film.png", "the-list.png"])
      writeFileSync(join(dir, "screenshots", file), Buffer.from(PIXEL, "base64"));
    write(dir, { "state.json": JSON.stringify(state) });
    return state;
  }

  test("asks for a change to a finished thread, below what was finished", async () => {
    const work = { gate: "g", write: { "feature.txt": "done", "more.txt": "x" }, commit: true };
    const w = world({
      scenario: {
        build: [{ ...work, gate: undefined, write: { "feature.txt": "done" } }, work],
        reply: [{ gate: "r" }, "answer: On both."],
      },
    });
    await finished(w);
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    const page = browse(w, port);
    await page.open(pathOf(link));
    await page.open("/threads/feat");
    await page.wait("Ready to merge");
    await page.type(/textbox "Ask for a change"/, "Also for a director", "phone", true);
    await w.atGate("r");
    const before = /Dates are written out[^]*Opened the list[^]*Also for a director[^]*/;
    const reading = await page.wait("Reading your message");
    expect(reading).toMatch(new RegExp(`${before.source}Nothing needed from you`));
    expect(reading).not.toContain("This is read");
    w.go("r");
    await w.atGate("g");
    const building = await page.wait('heading "Building"');
    expect(building).toMatch(new RegExp(`${before.source}Will do: the new way[^]*Nothing needed from you`));
    expect(building).toContain("Open screenshot: The list");
    w.go("g");
    const ready = await page.wait("Ready to merge");
    expect(ready).toMatch(new RegExp(`${before.source}Will do: the new way[^]*The new way[^]*Open pull request`));
    // Nothing newer was tried, so what was tried stays with the work it is of.
    expect(ready.split("Opened the list")).toHaveLength(2);
    expect(await page.open("/threads/feat")).toMatch(before);

    await page.type(/textbox "Ask for a change"/, "Is it on both pages?", "phone", true);
    expect(await page.wait("On both.")).toMatch(/Is it on both pages\?[^]*On both\./);
    await until(() => w.state().status === "done");
    expect(w.gh().filter((c) => c.args[1] === "create")).toHaveLength(1);
  });

  test("says that stuck work is still marked ready where GitHub has no drafts", async () => {
    const bad = { write: { "feature.txt": "bad" }, commit: true };
    const w = world({ scenario: { build: [{ write: { "feature.txt": "done" }, commit: true }, bad, bad, bad] } });
    expect(await w.feature()).toStartWith("[feat] done");
    write(w.scenario, { "gh-no-drafts": "" });
    await w.cli(["steer", "feat", "add stars"]);
    await w.cli(["status", "feat", "--wait"]);
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    const page = browse(w, port);
    await page.open(pathOf(link));
    await page.open("/threads/feat");
    const stuck = await page.wait("Its pull request could not be made a draft and is still marked ready.");
    expect(stuck).toContain('link "Open pull request"');
    expect(stuck).toContain('textbox "Tell it how to go on"');
    expect(stuck).not.toMatch(/draft pull request|Open the draft/);
  });

  test("puts a refused change back into the field, and says what a merged pull request lacks", async () => {
    const work = (gate?: string) => ({ gate, write: { "feature.txt": gate ? "more" : "bad" }, commit: true });
    const w = world({
      scenario: { build: [work(), work(), work(), { ...work("g"), write: { "feature.txt": "done" } }] },
    });
    expect(await w.feature()).toStartWith("[feat] stuck");
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    const page = browse(w, port);
    await page.open(pathOf(link));
    await page.open("/threads/feat");
    const field = /textbox "Tell it how to go on"/;
    write(w.worktree(), { "mine.txt": "x" });
    await page.type(field, "Try stars", "phone", true);
    const refused = await page.wait("Not sent: there are uncommitted files in its worktree.");
    expect(refused).toContain('value="Try stars"');
    expect(w.state().messages).toBeUndefined();
    rmSync(join(w.worktree(), "mine.txt"));
    await page.press("Enter");
    await w.atGate("g");
    const pr = { state: "MERGED", headRefOid: "0".repeat(40), mergedAt: "2026-01-02T10:00:00Z" };
    write(w.scenario, { "pr.json": JSON.stringify(pr) });
    w.go("g");
    const over = await page.wait("Merged without your change");
    expect(over).toContain("Its pull request was merged without the last change");
    expect(over).toContain("on the branch lazyass/feat.");
    expect(over).toContain('link "Open pull request"');
    expect(over).not.toMatch(/draft|textbox/);
  });

  test("opens a screenshot and a document of a finished thread, and changes how many threads run at once", async () => {
    const w = world();
    const state = await finished(w);
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    const page = browse(w, port);
    await page.open(pathOf(link));
    await page.wait('link "feat Ready to merge');
    await page.click(/link "feat/);
    const done = await page.wait('heading "Dates are written out"');
    expect(done).toContain("Tried in the app:");
    expect(done).toContain("Opened the list.");
    expect(done).toContain("The year only shows when it isn't this year.");

    // The next picture and closing leave one step back: the list of threads.
    const first = await page.click(/link "Open screenshot: A film"/);
    expect(first).toMatch(/path: \/threads\/feat\?shot=a-film\.png\n/);
    expect(first).toContain("1 of 2");
    expect(await page.click(/button "Next"/)).toContain("2 of 2");
    expect(await page.click(/button "Next"/)).toContain("2 of 2");
    expect(await page.press("Escape")).toMatch(/path: \/threads\/feat\n/);
    // One that is gone meanwhile closes.
    await page.click(/link "Open screenshot: The list"/);
    rmSync(join(w.home, "features", "feat", "screenshots", "the-list.png"));
    write(w.home, { "features/feat/state.json": JSON.stringify({ ...state, updatedAt: Date.now() }) });
    expect(await page.wait("2 of 2", "phone", { gone: true })).not.toContain("dialog");

    await page.click(/"Documents and cost"/);
    const spec = await page.click(/link "What will be built"/);
    expect(spec).toMatch(/path: \/threads\/feat\/documents\/spec\n/);
    const read = await page.wait('heading "Decided for you"');
    expect(read).not.toMatch(/heading "Title"|Readable dates/);
    expect(read).toContain("The list shows 3 November");
    expect(read).not.toMatch(/mine|Recipe|\[ \]/);
    expect(read).toContain("Done:");
    // A stuck thread whose draft was merged is done too, but nobody checked its work.
    const blocked = "Checks still fail after 3 attempts (task 1/2).";
    write(w.home, { "features/feat/state.json": JSON.stringify({ ...state, blocked }) });
    const unchecked = await page.wait("Done:", "phone", { gone: true });
    expect(unchecked).toContain("The list shows 3 November");
    expect(unchecked).not.toMatch(/Not yet|\[ \]/);
    expect(await page.click(/link "Back"/)).toMatch(/path: \/threads\/feat\n/);
    await page.click(/link "Back"/);

    await page.click(/link "Project: project/);
    expect(await page.click(/link "Settings"/)).toMatch(/path: \/settings\n/);
    await page.wait("0 of 3 running. New ones start right away.");
    await page.wait("Connected");
    // Several quick taps end at the last one.
    for (let i = 0; i < 2; i++) await page.click(/button "More threads at once"/);
    await page.click(/button "Fewer threads at once"/);
    await page.wait("0 of 4 running.");
    await until(() => /features = 4/.test(readFileSync(join(w.home, "config.toml"), "utf8")));
    await page.open("/settings");
    await page.wait("0 of 4 running.");
    expect(await page.problems()).toBe("None.");
  });

  test("keeps the look for every tab, and says what stays when finished working copies are removed", async () => {
    const w = world();
    const state = await finished(w);
    const head = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: w.worktree() }).stdout.toString().trim();
    const url = state.prUrl;
    const merged = JSON.stringify({ state: "MERGED", headRefOid: head, mergedAt: "2026-01-02T10:00:00Z" });
    write(w.scenario, { "pr.json": merged, "gh-auth": "The token of somebody is invalid." });
    write(w.home, { "features/feat/pull-request.json": JSON.stringify({ url, state: "merged", mergedAt: 1 }) });
    write(w.worktree(), { "mine.txt": "x" });
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    const open = await tabs(w, port);
    const one = await open(pathOf(link));
    await one.wait("Finished");
    const two = await open("/settings");
    await one.go("/settings");

    const theme = (tab: typeof one) => tab.run<string>("document.documentElement.dataset.theme");
    await one.click(".seg button:nth-child(3)");
    expect(await theme(one)).toBe("dark");
    await until(async () => (await theme(two)) === "dark");
    await one.reload();
    expect(await theme(one)).toBe("dark");

    // Only whether it is connected, nothing that gh said.
    await one.wait("Not connected. Log in on the computer with: gh auth login");
    expect(await one.text()).not.toContain("somebody");
    rmSync(join(w.scenario, "gh-auth"));
    await one.click("[aria-label='Check GitHub again']");
    await until(async () => !(await one.text()).includes("Not connected"));

    await one.wait("1 merged thread still takes up space.");
    await one.click(".setting .btn");
    await one.wait("Nothing was removed.");
    await one.wait("feat was not removed: there are uncommitted files in its worktree.");
    rmSync(join(w.worktree(), "mine.txt"));
    await one.click(".setting .btn");
    await one.wait("Removed 1 working copy.");
    await one.wait("No merged thread takes up space now.");
    expect(existsSync(w.worktree())).toBe(false);
    await two.wait("No merged thread takes up space now.");
  });

  test("asks for the projects again when the window with their details gets the focus", async () => {
    const w = world();
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    const tab = await (await tabs(w, port))(pathOf(link));
    await tab.wait("No threads yet");
    await tab.go(await tab.run<string>(`document.querySelector(".side a[href$='/details']").pathname`));
    await tab.wait("Environment");
    const asked = `(() => {
      const [real, paths] = [window.fetch, []];
      window.fetch = (path, o) => (paths.push(path), real(path, o));
      window.dispatchEvent(new Event("focus"));
      window.fetch = real;
      return paths.join();
    })()`;
    // Not while another answer is on its way.
    expect(await until(() => tab.run<string>(asked), 5000)).toBe("/v1/projects");
  });

  test("a project that is somewhere else is in the list after its first request, as the page says", async () => {
    const w = world();
    const [far, origin] = [join(w.root, "far", "trailmap"), join(w.root, "far", "trailmap.git")];
    Bun.spawnSync(["git", "clone", "-q", "--bare", w.origin, origin]);
    Bun.spawnSync(["git", "clone", "-q", origin, far]);
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    const page = browse(w, port);
    await page.open(pathOf(link));
    await page.wait("No threads yet");
    expect(await page.click(/link "Project: project/)).not.toContain("trailmap");
    await page.click(/link "Connect a project"/);
    await page.wait("Then it is in your list too.");
    expect(await w.cli(["start", "--name", "first", "add the feature"], { cwd: far })).toMatchObject({ code: 0 });
    expect(await page.wait("Environment")).toContain('link "Project: trailmap"');
  });

  test("shows a project's details, and the details of a new one as soon as it is connected", async () => {
    const chapter = (file: string) => `---\ncovers: ui/${file}\n---\nThe ${file}.\n`;
    const w = world({
      config: { ...CONFIG, deploy: "bun ship", verify: { map: "docs/map", start: "bun dev" } },
      files: {
        "docs/map/README.md": "The app.",
        "docs/map/list.md": chapter("list.tsx"),
        "docs/map/film.md": chapter("film.tsx"),
        "ui/list.tsx": "a",
        "ui/film.tsx": "a",
      },
    });
    write(w.project, { "ui/list.tsx": "b" });
    Bun.spawnSync(["git", "commit", "-qam", "change"], { cwd: w.project });
    const { link, port } = await app(w, copyOf(w, { packages: true }));
    const page = browse(w, port);
    await page.open(pathOf(link));
    await page.wait("No threads yet");
    await page.click(/link "Details"/);
    const details = await page.wait("Screens it can check");
    expect(details).toContain("1 of 2");
    expect(details).toContain("One screen has changed since it was last described.");
    expect(details).toContain("bun ship");
    expect(details).toContain('button "Copy the deploy command"');
    expect(details).toContain('heading "project is connected"');
    // A change of the settings file shows while the screen stays open.
    const settings = readFileSync(join(w.project, ".lazyass/config.toml"), "utf8");
    write(w.project, { ".lazyass/config.toml": settings.replace("bun ship", "bun launch") });
    await page.wait("bun launch");
    renameSync(join(w.project, ".git", "refs", "heads"), join(w.project, ".git", "refs", "away"));
    write(w.project, { "docs/map/film.md": chapter("film.tsx") });
    expect(await page.wait("The files that describe them can't be read.")).not.toContain("None yet");
    renameSync(join(w.project, ".git", "refs", "away"), join(w.project, ".git", "refs", "heads"));

    await page.click(/link "Project: project/);
    await page.click(/link "Connect a project"/);
    const how = await page.wait("connect this project to the factory");
    expect(how).toContain("if its folder is next to the folder that the factory was cloned into");
    expect(how).toContain("give the factory your first request. Then it is in your list too.");
    const other = join(w.root, "pantry");
    write(other, { ".lazyass/config.toml": 'check = ["true"]\n' });
    Bun.spawnSync(["git", "init", "-q", other]);
    expect(await page.wait("Environment")).toContain('link "Project: pantry"');
  });

  test("has a screen for no project, no thread and no connection, and connects again", async () => {
    const w = world();
    const config = readFileSync(join(w.project, ".lazyass/config.toml"), "utf8");
    rmSync(join(w.project, ".lazyass/config.toml"));
    const clone = copyOf(w, { packages: true });
    const first = await app(w, clone);
    const page = browse(w, first.port);
    await page.open(pathOf(first.link));
    expect(await page.wait("No projects yet")).toContain("connect this project to the factory");
    write(w.project, { ".lazyass/config.toml": config });
    await page.open("/");
    await page.wait("No threads yet");
    expect(await page.problems()).toBe("None.");

    await first.stop();
    expect(await page.wait("No connection.")).toContain('button "Try again"');
    const second = await app(w, clone, first.port);
    await page.wait("this browser is not logged in anymore");
    await page.open(pathOf(second.link));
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

test("the link that opens the page works once, and a used or old one says how to get another", async () => {
  const w = world();
  const { link, opened, port, out } = await app(w, copyOf(w, { packages: true }));
  const key = link.searchParams.get("key")!;
  // Other users of the computer can read the arguments that the browser was opened with.
  expect(opened + out()).not.toContain(key);
  const ticket = new URL(opened).searchParams.get("ticket")!;
  const files = () => readdirSync(join(w.home, "tickets")).sort();
  const hash = new Bun.CryptoHasher("sha256").update(ticket).digest("hex");
  const kept = `${port}-${hash}`;
  // The browser gets a file that only this user can read, and the terminal another link.
  let printed: string | undefined;
  if (process.platform !== "win32") {
    const page = join(w.home, "tickets", `${kept}.html`);
    expect(readFileSync(join(w.root, "link.arg"), "utf8").trim()).toBe(page);
    expect([page, join(w.home, "tickets")].map((f) => statSync(f).mode & 0o777)).toEqual([0o600, 0o700]);
    printed = await until(() => /http:\S+ticket=[0-9a-f]{64}/.exec(out())?.[0]);
    expect(printed).not.toBe(opened);
    expect(files()).toHaveLength(3);
    expect(files().join()).not.toContain(ticket);
  }

  // Only the first address takes it, and only one of two at the same time.
  expect((await fetch(`http://127.0.0.1:${port}/v1/info?ticket=${ticket}`)).status).toBe(401);
  const both = await Promise.all([1, 2].map(() => fetch(opened, { redirect: "manual" })));
  expect(both.map((r) => r.status).sort()).toEqual([200, 401]);
  const first = both.find((r) => r.status === 200)!;
  expect(first.headers.get("refresh")).toBe("0; url=/");
  const cookie = first.headers.get("set-cookie")!.split(";")[0]!;
  expect((await fetch(new URL("/v1/info", opened), { headers: { cookie } })).status).toBe(200);
  if (printed) expect((await fetch(printed)).status).toBe(200);
  expect(files()).toEqual([]);
  expect(await (await fetch(opened)).text()).toContain("Open the page with: lazyass app");

  // One that nobody used is of no use later.
  const file = join(w.home, "tickets", kept);
  writeFileSync(file, "");
  const old = new Date(Date.now() - 11 * 60_000);
  utimesSync(file, old, old);
  expect((await fetch(opened, { redirect: "manual" })).status).toBe(401);
  expect(existsSync(file)).toBe(false);
  for (const wrong of ["", "x", "../key", "0".repeat(64)])
    expect((await fetch(new URL(`/?ticket=${wrong}`, opened), { redirect: "manual" })).status).toBe(401);
});

test.skipIf(process.platform === "win32")("a stopped page leaves nothing that lets a browser in", async () => {
  const w = world();
  const { pid } = await app(w, copyOf(w, { packages: true }));
  const left = () => readdirSync(join(w.home, "tickets")).length;
  await until(() => left() === 3);
  process.kill(pid, "SIGINT");
  await until(() => left() === 0);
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
  expect(again).toMatchObject({ code: 0, err: "" });
  const [said, ...printed] = again.out.split("\n");
  expect(said).toBe(`It already runs at http://127.0.0.1:${first.port}`);
  // Windows hides the arguments of a program from other users, so there the browser gets the link itself.
  expect(printed.join()).toMatch(process.platform === "win32" ? /^$/ : /open this link yourself.*\?ticket=/);
  const second = first.catcher.link()!;
  expect(second).not.toBe(first.opened);
  for (const link of [first.opened, second]) expect((await fetch(link)).status).toBe(200);
  const noBrowser = await start(first.port, { BROWSER: join(w.root, "none") });
  const how = "No browser could be opened. Open this link yourself. It works once, within 10 minutes:\n";
  expect(noBrowser.out).toContain(`${how}http://127.0.0.1:${first.port}/?ticket=`);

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

test("with a public address it opens no browser, and prints a link for each device", async () => {
  const w = world();
  const clone = copyOf(w, { packages: true });
  const catcher = linkCatcher(w);
  const start = (...args: string[]) =>
    Bun.spawn([process.execPath, join(clone, "factory", "src", "cli.ts"), "app", ...args], {
      cwd: w.root,
      env: { ...w.env, BROWSER: catcher.path },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
  const refused = async (...args: string[]) => {
    const p = start(...args);
    expect(await p.exited).not.toBe(0);
    return new Response(p.stderr).text();
  };
  for (const address of ["http://lazyass.example.com", "https://lazyass.example.com/page", "lazyass.example.com"])
    expect(await refused("--public", address)).toContain("--public needs an https address without a path");
  expect(await refused("--listen", "0.0.0.0")).toContain("--listen only works with --public");
  expect(await refused("--public", "https://lazyass.example.com", "--listen", "here")).toContain(
    "--listen needs an IP",
  );

  const args = ["--public", "https://lazyass.example.com/", "--listen", "0.0.0.0"];
  const p = start("--port", "0", ...args);
  running.push({
    stop: async () => {
      await killTree(p.pid);
      await p.exited;
    },
  });
  let out = "";
  void (async () => {
    for await (const chunk of p.stdout.pipeThrough(new TextDecoderStream())) out += chunk;
  })();
  const LINK = /^https:\/\/lazyass\.example\.com(\/\?ticket=[0-9a-f]{64})$/m;
  const first = await until(() => LINK.exec(out)?.[1]);

  const port = /^http:\/\/127\.0\.0\.1:(\d+)$/m.exec(out)![1]!;
  const again = start("--port", port, ...args);
  const second = LINK.exec(await new Response(again.stdout).text())?.[1];
  expect(await again.exited).toBe(0);
  expect(second).not.toBe(first);
  // Through another address than 127.0.0.1, as a proxy would.
  for (const path of [first, second!]) {
    const opened = await fetch(`http://127.0.0.2:${port}${path}`);
    expect(opened.status).toBe(200);
    expect(opened.headers.get("set-cookie")).toContain("Secure");
  }
  expect(catcher.link()).toBeUndefined();
});
