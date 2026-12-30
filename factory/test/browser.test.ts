// The browser server for real: an installed Chromium, a small local app, driven over stdio.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { findBrowser, resolverRules } from "../src/app-checks/chromium.ts";
import { removeProfile } from "../src/app-checks/start-app.ts";
import { killTree } from "../src/process.ts";
import { REPO, until } from "./helpers.ts";

setDefaultTimeout(60_000);

let installed = true;
try {
  findBrowser();
} catch (e: any) {
  installed = false;
  console.warn(`Skipping the browser tests: ${e.message}`);
}

const root = mkdtempSync(join(tmpdir(), "la-browser-"));
let app: ReturnType<typeof Bun.serve>;
let other: ReturnType<typeof Bun.serve>;
let hits = 0;

const HOME = `<title>App</title><h1>Watchlist</h1>
<button onclick="this.textContent='Watched'">Mark watched</button>
<form onsubmit="event.preventDefault(); out.textContent = 'Hello ' + who.value"><input id="who" aria-label="Name" value="old"></form>
<p id="out"></p>
<div id="row"><button>First</button><button>Second</button></div>
<button onclick="setTimeout(() => this.textContent = 'Loaded', 700)">Load</button>
<button onclick="this.remove()">Delete</button>
<button onclick="alert('Sure?'); out.textContent = 'after dialog'">Ask</button>
<button onclick="console.error('it broke'); fetch('/missing')">Break</button>
<a href="/me" target="_blank">New tab</a>
<a href="https://example.com/">Outside</a>
<script>
addEventListener('keydown', (e) => {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  const all = [...row.children];
  if (step) all[(all.indexOf(document.activeElement) + step + all.length) % all.length].focus();
  if (e.key === 'Escape') out.textContent = 'escaped';
});
</script>`;

const html = (body: string, headers: Record<string, string> = {}) =>
  new Response(body, { headers: { "content-type": "text/html", ...headers } });

beforeAll(() => {
  other = Bun.serve({
    port: 0,
    hostname: "0.0.0.0",
    fetch: () => (hits++, new Response("OTHER", { headers: { "access-control-allow-origin": "*" } })),
  });
  app = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(r) {
      const url = new URL(r.url);
      if (url.pathname === "/") return html(HOME);
      if (url.pathname === "/login")
        return html("<title>In</title>signed in", { "set-cookie": `who=${url.searchParams.get("who")}; Path=/` });
      if (url.pathname === "/me") return html(`<title>Me</title><p>user: ${r.headers.get("cookie") ?? "none"}</p>`);
      if (url.pathname === "/away") return Response.redirect(`http://127.0.0.1:${other.port}/`);
      if (url.pathname === "/reach")
        return html(`<title>Reach</title><p id="out">trying</p><script>
          Promise.all(["https://example.com/", "http://127.0.0.2:${other.port}/", "http://localhost:${other.port}/"]
            .map((u) => fetch(u).then(() => "REACHED " + u, () => "blocked"))).then((r) => out.textContent = r.join(" "));
        </script>`);
      return new Response("no", { status: 404 });
    },
  });
});

afterAll(() => {
  void app?.stop(true);
  void other?.stop(true);
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  } catch {
    // the browser may still hold a file
  }
});

/** Processes of the browser that has this profile. */
function browsers(profile: string): number {
  const windows = process.platform === "win32";
  const list = windows
    ? Bun.spawnSync([
        "powershell",
        "-NoProfile",
        "-Command",
        "Get-CimInstance Win32_Process -Filter \"name<>'powershell.exe' and name<>'bun.exe'\" | ForEach-Object CommandLine",
      ])
    : Bun.spawnSync(["ps", "-A", "-ww", "-o", "args="]);
  return list.stdout
    .toString()
    .split("\n")
    .filter((l) => l.includes(profile) && !l.includes("browser.ts")).length;
}

function start(name: string, browser?: string) {
  const dirs = { shots: join(root, name, "shots"), profile: join(root, name, "profile") };
  const p = Bun.spawn(
    [
      process.execPath,
      join(REPO, "factory", "src", "app-checks", "browser.ts"),
      JSON.stringify({ url: app.url.href, hosts: [], ...dirs }),
    ],
    {
      env: browser ? { ...process.env, LAZYASS_BROWSER: browser } : process.env,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "inherit",
    },
  );
  const answers = new Map<unknown, any>();
  void (async () => {
    let buffer = "";
    for await (const chunk of p.stdout.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      for (let at; (at = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(at + 1)) {
        const message = JSON.parse(buffer.slice(0, at));
        answers.set(message.id, message);
      }
    }
  })();
  let id = 0;
  const send = (line: string) => {
    void p.stdin.write(line + "\n");
    void p.stdin.flush();
  };
  async function rpc(method: string, params?: object): Promise<any> {
    const n = ++id;
    send(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }));
    return until(() => answers.get(n), 40_000);
  }
  async function call(tool: string, args: object = {}) {
    const { result, error } = await rpc("tools/call", { name: tool, arguments: args });
    if (error) return { failed: true, out: error.message as string, content: [] as any[] };
    return {
      failed: result.isError as boolean,
      out: result.content[0].text as string,
      content: result.content as any[],
    };
  }
  const ok = async (tool: string, args: object = {}) => {
    const r = await call(tool, args);
    if (r.failed) throw new Error(`${tool}: ${r.out}`);
    return r.out;
  };
  return { p, rpc, call, ok, send, answers, ...dirs };
}

const ref = (outline: string, label: string) => {
  const m = new RegExp(`"${label}".*\\[ref=(e\\d+)\\]`).exec(outline);
  if (!m) throw new Error(`no ${label} in:\n${outline}`);
  return m[1]!;
};

test("the resolver rules allow the app and the listed hosts only", () => {
  expect(resolverRules([])).toBe("MAP * ~NOTFOUND , EXCLUDE 127.0.0.1");
  expect(resolverRules(["image.tmdb.org"])).toBe("MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE image.tmdb.org");
});

test("a browser that can't start: the error has its reason", async () => {
  const b = start("broken", process.execPath); // Bun refuses a browser's flags
  const { failed, out } = await b.call("open", { screen: "tv", path: "/" });
  expect(failed).toBe(true);
  expect(out).toMatch(/^The browser closed\. Open the page again\. It said: .+/);
  void b.p.stdin.end();
  await b.p.exited;
});

describe.skipIf(!installed)("the browser server", () => {
  let b: ReturnType<typeof start>;
  let page: string;
  const home = async () => (page = await b.ok("open", { screen: "tv", path: "/", width: 1920, height: 1080 }));
  beforeAll(() => {
    b = start("main");
  });
  afterAll(() => b?.p.kill());

  test("the handshake", async () => {
    // A newer client probes first; this answer makes it fall back.
    expect((await b.rpc("server/discover")).error.code).toBe(-32601);
    const init = await b.rpc("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "t", version: "1" },
    });
    expect(init.result).toMatchObject({
      protocolVersion: "2025-11-25",
      capabilities: { tools: {} },
      serverInfo: { name: "lazyass-browser" },
    });
    expect((await b.rpc("initialize", { protocolVersion: "1999-01-01" })).result.protocolVersion).toBe("2025-11-25");
    b.send(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
    expect((await b.rpc("ping")).result).toEqual({});
    expect((await b.rpc("tools/list")).result.tools.map((t: any) => t.name)).toEqual([
      "open",
      "look",
      "click",
      "type",
      "press",
      "wait",
      "screenshot",
      "problems",
    ]);
    b.send("not json");
    await until(() => b.answers.get(null)?.error.code === -32700);
    expect((await b.call("eval", { screen: "tv" })).out).toBe("Unknown tool: eval");
  });

  test("the outline, click, type and stale refs", async () => {
    await home();
    // Nothing to report: the browser's own first tab is no tab of the app.
    expect(page).toStartWith("screen: tv\n");
    expect(await b.ok("look", { screen: "tv" })).toStartWith("screen: tv\n");
    for (const part of ["screen: tv\npath: /\ntitle: App", 'heading "Watchlist" level=1', 'textbox "Name" value="old"'])
      expect(page).toContain(part);

    page = await b.ok("click", { screen: "tv", ref: ref(page, "Mark watched") });
    expect(page).toContain('button "Watched"');

    page = await b.ok("type", { screen: "tv", ref: ref(page, "Name"), text: "Ada", submit: true });
    expect(page).toContain("Hello Ada");

    const gone = ref(page, "Delete");
    page = await b.ok("click", { screen: "tv", ref: gone });
    expect(page).not.toContain('"Delete"');
    const stale = await b.call("click", { screen: "tv", ref: gone });
    expect(stale).toMatchObject({ failed: true });
    expect(stale.out).toContain("Use a ref from the latest outline.");
    // A ref of an earlier document.
    const old = ref(page, "Load");
    await home();
    expect((await b.call("click", { screen: "tv", ref: old })).failed).toBe(true);
  });

  test("arrow keys and Escape", async () => {
    await home();
    page = await b.ok("click", { screen: "tv", ref: ref(page, "First") });
    page = await b.ok("press", { screen: "tv", key: "ArrowRight" });
    expect(page).toMatch(/button "Second" focused/);
    page = await b.ok("press", { screen: "tv", key: "ArrowLeft" });
    expect(page).toMatch(/button "First" focused/);
    expect(await b.ok("press", { screen: "tv", key: "Escape" })).toContain("escaped");
    expect((await b.call("press", { screen: "tv", key: "F12" })).out).toContain("key is one of");
  });

  test("wait, dialog, new tab and problems", async () => {
    await home();
    page = await b.ok("click", { screen: "tv", ref: ref(page, "Load") });
    expect(await b.ok("wait", { screen: "tv", text: "Loaded" })).toContain('button "Loaded"');
    expect(await b.ok("wait", { screen: "tv", text: "Nothing like it", gone: true })).toContain("Loaded");
    const late = await b.call("wait", { screen: "tv", text: "Nothing like it", seconds: 1 });
    expect(late.out).toContain('After 1s "Nothing like it" is not on the page.');

    page = await b.ok("click", { screen: "tv", ref: ref(page, "Ask") });
    expect(page).toContain('A alert dialog said "Sure?". It was accepted.');
    expect(page).toContain("after dialog");

    page = await b.ok("click", { screen: "tv", ref: ref(page, "New tab") });
    if (!page.includes("A new tab was opened")) page = await b.ok("look", { screen: "tv" });
    expect(page).toContain("A new tab was opened");
    expect(page).toContain("path: /\n");

    await b.ok("problems");
    await b.ok("click", { screen: "tv", ref: ref(page, "Break") });
    const problems = await until(async () => {
      const p = await b.ok("problems");
      return p.includes("404") && p;
    });
    expect(problems).toContain("tv: request 404:");
    expect(await b.ok("problems")).toBe("None.");
  });

  test("two screens have their own cookies", async () => {
    await b.ok("open", { screen: "phone", path: "/login?who=ada", width: 390, height: 844, touch: true });
    await b.ok("open", { screen: "tv", path: "/login?who=grace" });
    expect(await b.ok("open", { screen: "phone", path: "/me" })).toContain("user: who=ada");
    expect(await b.ok("open", { screen: "tv", path: "/me" })).toContain("user: who=grace");
    expect(await b.ok("open", { screen: "guest", path: "/me" })).toContain("user: none");
    // A tap on the touch screen is a click too.
    page = await b.ok("open", { screen: "phone", path: "/" });
    expect(await b.ok("click", { screen: "phone", ref: ref(page, "Mark watched") })).toContain('button "Watched"');
  });

  test("a screenshot is a PNG in the folder, and names can't leave it", async () => {
    await home();
    const r = await b.call("screenshot", { screen: "tv", name: "watchlist" });
    expect(r.out).toBe("Saved as watchlist.png.");
    expect(r.content[1]).toMatchObject({ type: "image", mimeType: "image/png" });
    expect([...readFileSync(join(b.shots, "watchlist.png")).subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    for (const name of ["../x", "a/b", "a\\b", "C:x", "nul", "con.png", ".hidden", "x.txt", ""])
      expect([name, (await b.call("screenshot", { screen: "tv", name })).failed]).toEqual([name, true]);
    expect(readdirSync(b.shots)).toEqual(["watchlist.png"]);
  });

  test("only paths of the app, and no way out of it", async () => {
    for (const path of [
      "https://example.com/",
      "//example.com/",
      "/\\example.com",
      "file:///etc/passwd",
      "me",
      "/a b",
      "javascript:alert(1)",
    ])
      expect([path, (await b.call("open", { screen: "tv", path })).failed]).toEqual([path, true]);
    expect((await b.call("open", { screen: "tv", path: "/", url: "x" })).out).toBe('open has no argument "url".');
    expect((await b.call("open", { screen: "tv", path: 1 })).out).toContain("must be of type string");
    expect((await b.call("open", { screen: "../x", path: "/" })).failed).toBe(true);
    expect((await b.call("look", { screen: "none" })).out).toContain('No screen "none" yet');

    // A redirect to another local server.
    let out = await b.ok("open", { screen: "tv", path: "/away" });
    expect(out).toContain("The page left the app, to http://127.0.0.1:");
    expect(out).toContain("path: /\n");
    // A link to the internet.
    out = await b.ok("click", { screen: "tv", ref: ref(out, "Outside") });
    expect(out).toContain("The page left the app, to https://example.com/");
    expect(out).toContain("path: /\n");

    // Only the redirect above was to 127.0.0.1; nothing here gets through.
    hits = 0;
    await b.ok("open", { screen: "tv", path: "/reach" });
    expect(await b.ok("wait", { screen: "tv", text: "trying", gone: true })).toContain("blocked blocked blocked");
    expect(hits).toBe(0);
  });

  test("closing stdin ends it and the browser, and nothing holds the profile", { timeout: 120_000 }, async () => {
    expect(browsers(b.profile)).toBeGreaterThan(0);
    void b.p.stdin.end();
    await b.p.exited;
    // Edge's small helpers can take over 30 seconds to notice on a busy machine, as in the test below.
    await until(() => browsers(b.profile) === 0, 60_000);
    // The server removes its profile if it can. One of Edge's helpers may hold it longer: then its starter removes it.
    await until(() => {
      removeProfile(b.profile);
      return !existsSync(b.profile);
    }, 20_000);
  });

  test("a killed server leaves no browser behind", { timeout: 120_000 }, async () => {
    for (const how of ["alone", "tree"]) {
      const k = start(how);
      await k.ok("open", { screen: "s", path: "/" });
      expect(browsers(k.profile)).toBeGreaterThan(0);
      if (how === "tree") await killTree(k.p.pid);
      else k.p.kill("SIGKILL");
      await k.p.exited;
      // The browser ends at once; Edge's small helpers take up to 15 seconds to notice.
      await until(() => browsers(k.profile) === 0, 40_000);
    }
  });
});
