// The browser the Verifier uses: a small MCP server over stdio. It drives an installed Chromium over the
// DevTools protocol and reaches only the app it was given.
//
//   bun browser.ts '{"url":"http://127.0.0.1:5173","hosts":[],"shots":"<folder>","profile":"<folder>"}'
//
// The protocol goes over pipes, not a port: nothing else can connect, and the browser exits when this process does.
// MCP: https://modelcontextprotocol.io/specification/2025-11-25
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Options = { url: string; hosts: string[]; shots: string; profile: string };

export function findBrowser(env: Record<string, string | undefined> = process.env): string {
  if (env.LAZYASS_BROWSER) {
    if (existsSync(env.LAZYASS_BROWSER)) return env.LAZYASS_BROWSER;
    throw new Error(`LAZYASS_BROWSER is not a file: ${env.LAZYASS_BROWSER}`);
  }
  const found =
    process.platform === "win32"
      ? [
          "Microsoft\\Edge\\Application\\msedge.exe",
          "Google\\Chrome\\Application\\chrome.exe",
          "Chromium\\Application\\chrome.exe",
        ]
          .flatMap((p) =>
            [env["ProgramFiles(x86)"], env.ProgramFiles, env.LOCALAPPDATA].map((root) => root && join(root, p)),
          )
          .find((p) => p && existsSync(p))
      : [
          "microsoft-edge",
          "microsoft-edge-stable",
          "google-chrome",
          "google-chrome-stable",
          "chromium",
          "chromium-browser",
        ]
          .map((name) => Bun.which(name))
          .find(Boolean);
  if (!found)
    throw new Error("No Chromium browser found. Install Edge, Chrome or Chromium, or set LAZYASS_BROWSER to its path.");
  return found;
}

/** Everything but the app and the allowed hosts does not resolve, IP addresses included. */
export const resolverRules = (hosts: string[]) =>
  `MAP * ~NOTFOUND , ${["127.0.0.1", ...hosts].map((h) => `EXCLUDE ${h}`).join(" , ")}`;

const text = { type: "string" };
const number = { type: "integer" };
const flag = { type: "boolean" };
const KEYS: Record<string, [code: string, vk: number, typed?: string]> = {
  ArrowUp: ["ArrowUp", 38],
  ArrowDown: ["ArrowDown", 40],
  ArrowLeft: ["ArrowLeft", 37],
  ArrowRight: ["ArrowRight", 39],
  Enter: ["Enter", 13, "\r"],
  Escape: ["Escape", 27],
  Tab: ["Tab", 9],
  Backspace: ["Backspace", 8],
  Delete: ["Delete", 46],
  Space: ["Space", 32, " "],
  Home: ["Home", 36],
  End: ["End", 35],
  PageUp: ["PageUp", 33],
  PageDown: ["PageDown", 34],
};

const tool = (name: string, description: string, properties: object, required: string[]) => ({
  name,
  description,
  inputSchema: { type: "object", properties, required, additionalProperties: false },
});

export const TOOLS = [
  tool(
    "open",
    "Opens a path of the app on a screen. Each screen name has its own cookies and size (default 1280x720; a phone is about 390x844 with touch, a TV 1920x1080). Returns the page.",
    {
      screen: text,
      path: { type: "string", description: 'Starts with "/". Never a full URL.' },
      width: number,
      height: number,
      touch: flag,
    },
    ["screen", "path"],
  ),
  tool(
    "look",
    "The page as a text outline, with a [ref=..] for what can be acted on. `from` skips lines of a long page.",
    { screen: text, from: number },
    ["screen"],
  ),
  tool("click", "Clicks or taps an element.", { screen: text, ref: text }, ["screen", "ref"]),
  tool(
    "type",
    "Replaces the text of a field. `submit` presses Enter after it.",
    { screen: text, ref: text, text, submit: flag },
    ["screen", "ref", "text"],
  ),
  tool(
    "press",
    "Presses a key, as on a keyboard or TV remote.",
    { screen: text, key: { type: "string", enum: Object.keys(KEYS) } },
    ["screen", "key"],
  ),
  tool(
    "wait",
    "Waits until a text shows on the page, or with `gone` until it no longer does.",
    { screen: text, text, gone: flag, seconds: number },
    ["screen", "text"],
  ),
  tool("screenshot", "Saves a picture of the screen under a short name, and shows it.", { screen: text, name: text }, [
    "screen",
    "name",
  ]),
  tool("problems", "Console errors and failed requests since the last call.", {}, []),
];

type Screen = {
  name: string;
  context: string;
  target: string;
  session: string;
  touch: boolean;
  /** ref to DOM node, of the last outline, and the document it was made of. */
  refs: Map<string, number>;
  loader: string;
  loading: boolean;
  busy: Map<string, string>;
  changed: number;
  notes: string[];
};
type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

const OUTLINE_MAX = 8000;
const ACTABLE = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "checkbox",
  "radio",
  "combobox",
  "listbox",
  "option",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "switch",
  "slider",
  "spinbutton",
  "treeitem",
  "gridcell",
]);
const cut = (s: string, n = 200) => (s.length > n ? s.slice(0, n) + "..." : s);
const clean = (s: string | number | boolean | null | undefined) =>
  cut(
    String(s ?? "")
      .replace(/\s+/g, " ")
      .trim(),
  );

// Bun.connect takes an open pipe too, but its overloads leave that out.
const connect = (pipe: Bun.FdSocketOptions) => Bun.connect(pipe as any);

function server(o: Options) {
  const origin = new URL(o.url).origin;
  const screens = new Map<string, Screen>();
  const waiting = new Map<number, { done: (v: any) => void; fail: (e: Error) => void }>();
  const tabs = new Map<string, string>(); // tabs a page opened: target to URL
  const problems: string[] = [];
  let child: Bun.Subprocess | undefined;
  let input: Bun.Socket | undefined;
  let unsent: Buffer = Buffer.alloc(0);
  let id = 0;

  const note = (line: string) => problems.length < 50 && problems.push(cut(line, 300));
  const bySession = (session: string) => [...screens.values()].find((s) => s.session === session);

  function send(method: string, params: object = {}, sessionId?: string, waitMs = 20_000): Promise<any> {
    return new Promise((done, fail) => {
      if (!child) return fail(new Error("The browser closed. Open the page again."));
      const n = ++id;
      const timer = setTimeout(
        () => (waiting.delete(n), fail(new Error(`The browser did not answer (${method}).`))),
        waitMs,
      );
      waiting.set(n, { done: (v) => (clearTimeout(timer), done(v)), fail: (e) => (clearTimeout(timer), fail(e)) });
      unsent = Buffer.concat([unsent, Buffer.from(JSON.stringify({ id: n, method, params, sessionId }) + "\0")]);
      flush();
    });
  }
  /** The pipe may take only a part. The rest goes when it drains. */
  function flush() {
    const sent = input?.write(unsent) ?? 0;
    if (sent > 0) unsent = unsent.subarray(sent);
  }
  const quiet = (p: Promise<unknown>) => void p.catch(() => {});

  function event(method: string, p: any, session?: string) {
    if (method === "Target.targetCreated" || method === "Target.targetInfoChanged") {
      // A page opened by one of the screens: in its context, and not the screen itself. Our own new screen
      // isn't listed yet, and the browser's first tab is in no screen's context.
      const t = p.targetInfo;
      const opened =
        t.type === "page" &&
        [...screens.values()].some((s) => s.context === t.browserContextId && s.target !== t.targetId);
      if (opened && (method === "Target.targetCreated" || tabs.has(t.targetId))) tabs.set(t.targetId, t.url);
      return;
    }
    const s = session ? bySession(session) : undefined;
    if (!s) return;
    s.changed = Date.now();
    const where = `${s.name}:`;
    if (method === "Page.javascriptDialogOpening") {
      // Left open, it would hang every later step.
      s.notes.push(`A ${p.type} dialog said "${clean(p.message)}". It was accepted.`);
      quiet(send("Page.handleJavaScriptDialog", { accept: true }, s.session));
    } else if (method === "Page.frameStartedLoading") s.loading = true;
    else if (method === "Page.frameStoppedLoading") s.loading = false;
    else if (method === "Network.requestWillBeSent") {
      if (p.type !== "EventSource") s.busy.set(p.requestId, `${p.request.method} ${p.request.url}`);
    } else if (method === "Network.responseReceived") {
      if (p.response.status >= 400) note(`${where} request ${p.response.status}: ${p.response.url}`);
    } else if (method === "Network.loadingFinished") s.busy.delete(p.requestId);
    else if (method === "Network.loadingFailed") {
      if (!p.canceled) note(`${where} request failed (${p.errorText}): ${s.busy.get(p.requestId) ?? p.type}`);
      s.busy.delete(p.requestId);
    } else if (method === "Runtime.consoleAPICalled") {
      if (p.type === "error")
        note(`${where} console: ${p.args.map((a: any) => a.value ?? a.description ?? a.type).join(" ")}`);
    } else if (method === "Runtime.exceptionThrown")
      note(`${where} uncaught: ${p.exceptionDetails.exception?.description ?? p.exceptionDetails.text}`);
  }

  function kill() {
    const pid = child?.pid;
    child = undefined;
    if (!pid) return;
    if (process.platform === "win32")
      Bun.spawnSync(["taskkill", "/PID", String(pid), "/T", "/F"], {
        stdout: "ignore",
        stderr: "ignore",
        windowsHide: true,
      });
    else {
      try {
        process.kill(-pid, "SIGKILL"); // its own process group
      } catch {
        // already gone
      }
    }
  }

  /** Call when the server ends: no browser and no profile stay behind. */
  async function close() {
    const browser = child;
    if (!browser) return;
    // Asked first, it ends its own processes and lets go of the profile. Killed if it doesn't.
    quiet(send("Browser.close"));
    await Promise.race([browser.exited, Bun.sleep(2000)]);
    kill();
    // An agent's CLI may not give us this long; whoever started us removes what is left.
    for (const end = Date.now() + 3000; Date.now() < end; await Bun.sleep(50)) {
      try {
        return rmSync(o.profile, { recursive: true, force: true });
      } catch {
        // still held
      }
    }
  }

  async function launch() {
    if (child) return;
    const exe = findBrowser();
    rmSync(o.profile, { recursive: true, force: true });
    mkdirSync(o.profile, { recursive: true });
    screens.clear();
    const started = Bun.spawn(
      [
        exe,
        "--headless=new",
        "--remote-debugging-pipe",
        `--user-data-dir=${o.profile}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-extensions",
        "--mute-audio",
        // A proxy would resolve names itself, and WebRTC goes around the resolver rules.
        "--no-proxy-server",
        "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
        `--host-resolver-rules=${resolverRules(o.hosts)}`,
        "about:blank",
      ],
      {
        stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"],
        windowsHide: true,
        detached: process.platform !== "win32",
      },
    );
    child = started;
    input = undefined;
    unsent = Buffer.alloc(0);
    let said = "";
    void (async () => {
      for await (const text of started.stderr.pipeThrough(new TextDecoderStream())) said = (said + text).slice(-20_000);
    })().catch(() => {});
    const gone = async () => {
      if (child === started) child = undefined;
      const lost = [...waiting.values()];
      waiting.clear();
      await Bun.sleep(100); // for its last words
      const lines = said.split("\n").filter((l) => l.trim());
      const why = lines.find((l) => l.includes(":FATAL:")) ?? lines.at(-1);
      const reason = why ? ` It said: ${why.trim().slice(0, 500)}` : "";
      for (const w of lost) w.fail(new Error(`The browser closed. Open the page again.${reason}`));
    };
    void started.exited.then(gone);
    const [, , , toBrowser, fromBrowser] = started.stdio;
    let parts: Buffer[] = [];
    const data = (_: unknown, chunk: Buffer) => {
      for (let at; (at = chunk.indexOf(0)) >= 0; chunk = chunk.subarray(at + 1)) {
        const message = JSON.parse(Buffer.concat([...parts, chunk.subarray(0, at)]).toString());
        parts = [];
        if (message.id === undefined) event(message.method, message.params, message.sessionId);
        else {
          const w = waiting.get(message.id);
          waiting.delete(message.id);
          if (message.error) w?.fail(new Error(message.error.message));
          else w?.done(message.result);
        }
      }
      if (chunk.length) parts.push(chunk);
    };
    await connect({ fd: fromBrowser!, socket: { data } });
    input = await connect({ fd: toBrowser!, socket: { data() {}, drain: flush } });
    // The first answer comes after the browser has started, which took over 20 s on a fresh Linux machine.
    await send("Target.setDiscoverTargets", { discover: true }, undefined, 50_000);
    await send("Browser.setDownloadBehavior", { behavior: "deny" });
  }

  async function newScreen(name: string): Promise<Screen> {
    if (screens.size >= 6) throw new Error("There are 6 screens already. Use one of them.");
    const { browserContextId: context } = await send("Target.createBrowserContext");
    await send("Browser.setDownloadBehavior", { behavior: "deny", browserContextId: context });
    const { targetId: target } = await send("Target.createTarget", { url: "about:blank", browserContextId: context });
    const { sessionId: session } = await send("Target.attachToTarget", { targetId: target, flatten: true });
    const s: Screen = {
      name,
      context,
      target,
      session,
      touch: false,
      refs: new Map(),
      loader: "",
      loading: false,
      busy: new Map(),
      changed: 0,
      notes: [],
    };
    for (const domain of ["Page", "Runtime", "Network"]) await send(`${domain}.enable`, {}, session);
    screens.set(name, s);
    return s;
  }

  /** Until the page has been loaded and quiet for a moment. A page that never is, is shown as it is. */
  async function settle(s: Screen) {
    s.changed = Date.now();
    const end = Date.now() + 5000;
    while (Date.now() < end && (s.loading || s.busy.size || Date.now() - s.changed < 200)) await Bun.sleep(25);
  }

  const frame = async (s: Screen) => (await send("Page.getFrameTree", {}, s.session)).frameTree.frame;
  const inApp = (url: string) => url === "about:blank" || url === origin || url.startsWith(origin + "/");

  async function go(s: Screen, url: string) {
    const r = await send("Page.navigate", { url }, s.session);
    if (r.errorText) s.notes.push(`The page did not load: ${r.errorText}`);
    await settle(s);
  }

  async function outline(s: Screen) {
    const { nodes } = await send("Accessibility.getFullAXTree", {}, s.session);
    const byId = new Map<string, any>(nodes.map((n: any) => [n.nodeId, n]));
    const lines: string[] = [];
    const words: string[] = [];
    s.refs.clear();
    const walk = (n: any, depth: number, above: string) => {
      const role = n.role?.value;
      if (role === "InlineTextBox" || role === "LineBreak") return;
      let next = depth;
      let name = above;
      if (!n.ignored) {
        const props = Object.fromEntries((n.properties ?? []).map((p: any) => [p.name, p.value?.value]));
        const label = clean(n.name?.value);
        const value = clean(n.value?.value);
        words.push(label, value);
        const actable =
          role !== "RootWebArea" && n.backendDOMNodeId !== undefined && (ACTABLE.has(role) || props.focusable === true);
        const plain =
          role === "generic" ||
          role === "none" ||
          role === "RootWebArea" ||
          (role === "StaticText" && (!label || above.includes(label)));
        if (actable || !plain) {
          const ref = actable ? `e${n.backendDOMNodeId}` : undefined;
          if (ref) s.refs.set(ref, n.backendDOMNodeId);
          const states = [
            ...["checked", "pressed", "expanded", "selected"]
              .filter((k) => props[k] !== undefined)
              .map((k) => `${k}=${props[k]}`),
            ...["disabled", "focused", "required"].filter((k) => props[k] === true),
            ...(props.level ? [`level=${props.level}`] : []),
          ];
          const kind = role === "StaticText" ? "text" : role;
          lines.push(
            "  ".repeat(Math.min(depth, 8)) +
              [
                kind,
                label && JSON.stringify(label),
                value && `value=${JSON.stringify(value)}`,
                ...states,
                ref && `[ref=${ref}]`,
              ]
                .filter(Boolean)
                .join(" "),
          );
          next = depth + 1;
          name = label;
        }
      }
      for (const c of n.childIds ?? []) if (byId.has(c)) walk(byId.get(c), next, name);
    };
    if (nodes[0]) walk(nodes[0], 0, "");
    return { lines, words: words.join(" "), title: clean(nodes[0]?.name?.value) };
  }

  /** What every action returns: where the page is, what happened and what it looks like. */
  async function page(s: Screen, from = 0): Promise<string> {
    for (const [target, url] of tabs) {
      tabs.delete(target);
      s.notes.push(
        `A new tab was opened (${clean(url.startsWith(origin) ? url.slice(origin.length) : url) || "empty"}). It was closed; use open for a path of the app.`,
      );
      quiet(send("Target.closeTarget", { targetId: target }));
    }
    let f = await frame(s);
    const url: string = f.unreachableUrl || f.url;
    if (!inApp(url)) {
      s.notes.push(`The page left the app, to ${clean(url)}. That is not allowed; it is back at "/".`);
      await go(s, origin + "/");
      f = await frame(s);
    }
    const { lines, title } = await outline(s);
    s.loader = f.loaderId;
    let shown = 0;
    let size = 0;
    for (const line of lines.slice(from)) {
      if ((size += line.length + 1) > OUTLINE_MAX) break;
      shown++;
    }
    const more = lines.length - from - shown;
    const at = new URL(f.url.startsWith(origin) ? f.url : origin);
    const notes = s.notes.splice(0);
    return [
      ...notes,
      `screen: ${s.name}\npath: ${at.pathname}${at.search}${at.hash}\ntitle: ${title}`,
      ...lines.slice(from, from + shown),
      more > 0 ? `[${more} more lines: look with from=${from + shown}]` : "",
    ]
      .filter(Boolean)
      .join("\n");
  }

  /** The DOM node a ref stands for, scrolled into view, and the middle of it. */
  async function locate(s: Screen, ref: string) {
    const node = s.refs.get(ref);
    const stale = new Error(`No ${ref} on the page as it is now. Use a ref from the latest outline.`);
    if (node === undefined || (await frame(s)).loaderId !== s.loader) throw stale;
    let quads: number[][];
    try {
      await send("DOM.scrollIntoViewIfNeeded", { backendNodeId: node }, s.session);
      quads = (await send("DOM.getContentQuads", { backendNodeId: node }, s.session)).quads;
    } catch {
      throw stale;
    }
    const q = quads[0];
    if (!q) throw new Error(`${ref} is not visible.`);
    return { node, x: (q[0]! + q[2]! + q[4]! + q[6]!) / 4, y: (q[1]! + q[3]! + q[5]! + q[7]!) / 4 };
  }

  async function tap(s: Screen, x: number, y: number) {
    if (s.touch) {
      await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] }, s.session);
      await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }, s.session);
      return;
    }
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
      await send(
        "Input.dispatchMouseEvent",
        { type, x, y, button: type === "mouseMoved" ? "none" : "left", clickCount: 1 },
        s.session,
      );
  }

  async function press(s: Screen, key: string) {
    const [code, vk, typed] = KEYS[key]!;
    const event = { key: key === "Space" ? " " : key, code, windowsVirtualKeyCode: vk };
    await send("Input.dispatchKeyEvent", { ...event, type: typed ? "keyDown" : "rawKeyDown", text: typed }, s.session);
    await send("Input.dispatchKeyEvent", { ...event, type: "keyUp" }, s.session);
  }

  const size = (v: unknown, fallback: number) => {
    if (v === undefined) return fallback;
    if (!Number.isInteger(v) || (v as number) < 200 || (v as number) > 4096)
      throw new Error("width and height are whole numbers from 200 to 4096.");
    return v as number;
  };

  async function call(name: string, a: Record<string, any>): Promise<Content[]> {
    const said = (t: string): Content[] => [{ type: "text", text: t }];
    if (name === "problems") return said(problems.splice(0).join("\n") || "None.");
    if (!/^[\w-]{1,30}$/.test(a.screen)) throw new Error('screen is a short name of letters, digits, "-" and "_".');

    if (name === "open") {
      // Only a path: "//host" and "/\host" are addresses.
      const url = /^\/(?![/\\])[^\p{Cc} ]*$/u.test(a.path) ? new URL(a.path, origin) : undefined;
      if (url?.origin !== origin)
        throw new Error('path must be a path of the app, starting with one "/", without spaces.');
      await launch();
      const known = screens.get(a.screen);
      const s = known ?? (await newScreen(a.screen));
      if (!known || a.width !== undefined || a.height !== undefined || a.touch !== undefined) {
        s.touch = a.touch ?? s.touch;
        await send(
          "Emulation.setDeviceMetricsOverride",
          { width: size(a.width, 1280), height: size(a.height, 720), deviceScaleFactor: 1, mobile: s.touch },
          s.session,
        );
        await send("Emulation.setTouchEmulationEnabled", { enabled: s.touch }, s.session);
      }
      await go(s, url.href);
      return said(await page(s));
    }

    const s = screens.get(a.screen);
    if (!s) throw new Error(`No screen "${a.screen}" yet: open a path on it first.`);
    if (name === "look") return said(await page(s, Math.max(0, a.from ?? 0)));
    if (name === "click") {
      const at = await locate(s, a.ref);
      await tap(s, at.x, at.y);
    } else if (name === "type") {
      if (a.text.length > 2000) throw new Error("text is at most 2000 characters.");
      const at = await locate(s, a.ref);
      await tap(s, at.x, at.y);
      await send("DOM.focus", { backendNodeId: at.node }, s.session);
      await send(
        "Input.dispatchKeyEvent",
        {
          type: "rawKeyDown",
          key: "a",
          code: "KeyA",
          windowsVirtualKeyCode: 65,
          modifiers: 2,
          commands: ["selectAll"],
        },
        s.session,
      );
      await send(
        "Input.dispatchKeyEvent",
        { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 },
        s.session,
      );
      if (a.text) await send("Input.insertText", { text: a.text }, s.session);
      else await press(s, "Backspace");
      if (a.submit) await press(s, "Enter");
    } else if (name === "press") {
      if (!Object.hasOwn(KEYS, a.key)) throw new Error(`key is one of: ${Object.keys(KEYS).join(", ")}.`);
      await press(s, a.key);
    } else if (name === "wait") {
      const seconds = Math.min(Math.max(a.seconds ?? 10, 0), 60);
      const wanted = clean(a.text);
      if (!wanted) throw new Error("text must not be empty.");
      const end = Date.now() + seconds * 1000;
      for (;;) {
        const { words, lines } = await outline(s);
        if ((words.includes(wanted) || lines.join("\n").includes(wanted)) !== !!a.gone) break;
        if (Date.now() > end)
          throw new Error(
            `After ${seconds}s "${wanted}" ${a.gone ? "is still" : "is not"} on the page.\n${await page(s)}`,
          );
        await Bun.sleep(100);
      }
    } else if (name === "screenshot") {
      const file = /^(?!(con|prn|aux|nul|com\d|lpt\d)(\.png)?$)([a-z0-9][a-z0-9_-]{0,60})(\.png)?$/i.exec(a.name)?.[3];
      if (!file) throw new Error('name is a short file name of letters, digits, "-" and "_".');
      const { data } = await send("Page.captureScreenshot", { format: "png" }, s.session);
      mkdirSync(o.shots, { recursive: true });
      writeFileSync(join(o.shots, `${file}.png`), Buffer.from(data, "base64"));
      return [...said(`Saved as ${file}.png.`), { type: "image", data, mimeType: "image/png" }];
    }
    if (name !== "wait") await settle(s);
    return said(await page(s));
  }

  /** The answer to one message, or nothing for a notification. */
  async function handle(m: any): Promise<object | undefined> {
    if (m?.id === undefined) return;
    const reply = (result: object) => ({ jsonrpc: "2.0", id: m.id, result });
    const error = (code: number, message: string) => ({ jsonrpc: "2.0", id: m.id, error: { code, message } });
    if (m.method === "initialize") {
      const supported = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
      const asked = m.params?.protocolVersion;
      return reply({
        protocolVersion: supported.includes(asked) ? asked : supported[0],
        capabilities: { tools: {} },
        serverInfo: { name: "lazyass-browser", version: "1" },
      });
    }
    if (m.method === "ping") return reply({});
    if (m.method === "tools/list") return reply({ tools: TOOLS });
    // Also `server/discover` of newer clients, which then fall back to `initialize`.
    if (m.method !== "tools/call") return error(-32601, `Unknown method ${m.method}`);
    const found = TOOLS.find((t) => t.name === m.params?.name);
    if (!found) return error(-32602, `Unknown tool: ${m.params?.name}`);
    const args = m.params.arguments ?? {};
    const { properties, required } = found.inputSchema as {
      properties: Record<string, { type: string }>;
      required: string[];
    };
    try {
      for (const [key, value] of Object.entries(args)) {
        const want = Object.hasOwn(properties, key) ? properties[key]!.type : undefined;
        if (!want) throw new Error(`${found.name} has no argument "${key}".`);
        if (want === "integer" ? !Number.isInteger(value) : typeof value !== want)
          throw new Error(`"${key}" must be of type ${want}.`);
      }
      for (const key of required) if (args[key] === undefined) throw new Error(`"${key}" is missing.`);
      return reply({ content: await call(found.name, args), isError: false });
    } catch (e: any) {
      return reply({ content: [{ type: "text", text: e.message }], isError: true });
    }
  }

  return { handle, close };
}

if (import.meta.main) {
  const { handle, close } = server(JSON.parse(process.argv[2]!));
  let ending = false;
  const exit = () => {
    if (ending) return;
    ending = true;
    void close().finally(() => process.exit(0));
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, exit);
  process.stdout.on("error", exit);
  const write = (answer?: object) => answer && process.stdout.write(JSON.stringify(answer) + "\n");
  let queue: Promise<unknown> = Promise.resolve();
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    buffer += chunk;
    for (let at; (at = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(at + 1)) {
      let message: any;
      try {
        message = JSON.parse(buffer.slice(0, at));
      } catch {
        write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
        continue;
      }
      // Tool calls one at a time; a ping is answered while one runs.
      if (message?.method === "tools/call") queue = queue.then(() => handle(message).then(write, exit));
      else void handle(message).then(write);
    }
  });
  process.stdin.on("end", exit).on("close", exit);
}
