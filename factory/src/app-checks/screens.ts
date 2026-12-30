// The screens the Verifier opens: what is on each one, and acting on it as a user would.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { KEYS, type Options } from "./browser-tools.ts";
import { chromium } from "./chromium.ts";
import { clean, cut, outlineOf } from "./outline.ts";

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
/** The checked arguments of a tool. */
type Args = Record<string, any>;

const OUTLINE_MAX = 8000;

const said = (text: string): Content[] => [{ type: "text", text }];

const size = (v: number | undefined, fallback: number) => {
  if (v === undefined) return fallback;
  if (v < 200 || v > 4096) throw new Error("width and height are whole numbers from 200 to 4096.");
  return v;
};

/** What the tools do. `close` ends the browser. */
export function openScreens(o: Options) {
  const origin = new URL(o.url).origin;
  const screens = new Map<string, Screen>();
  const tabs = new Map<string, string>(); // tabs a page opened: target to URL
  const problems: string[] = [];
  const { send, tell, launch, close } = chromium(o, { start: () => screens.clear(), event });

  const note = (line: string) => problems.length < 50 && problems.push(cut(line, 300));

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
    const s = session ? [...screens.values()].find((screen) => screen.session === session) : undefined;
    if (!s) return;
    s.changed = Date.now();
    switch (method) {
      case "Page.javascriptDialogOpening":
        // Left open, it would hang every later step.
        s.notes.push(`A ${p.type} dialog said "${clean(p.message)}". It was accepted.`);
        return tell("Page.handleJavaScriptDialog", { accept: true }, s.session);
      case "Page.frameStartedLoading":
        s.loading = true;
        return;
      case "Page.frameStoppedLoading":
        s.loading = false;
        return;
      case "Network.requestWillBeSent":
        if (p.type !== "EventSource") s.busy.set(p.requestId, `${p.request.method} ${p.request.url}`);
        return;
      case "Network.responseReceived":
        if (p.response.status >= 400) note(`${s.name}: request ${p.response.status}: ${p.response.url}`);
        return;
      case "Network.loadingFinished":
        s.busy.delete(p.requestId);
        return;
      case "Network.loadingFailed":
        if (!p.canceled) note(`${s.name}: request failed (${p.errorText}): ${s.busy.get(p.requestId) ?? p.type}`);
        s.busy.delete(p.requestId);
        return;
      case "Runtime.consoleAPICalled":
        if (p.type === "error")
          note(`${s.name}: console: ${p.args.map((a: any) => a.value ?? a.description ?? a.type).join(" ")}`);
        return;
      case "Runtime.exceptionThrown":
        note(`${s.name}: uncaught: ${p.exceptionDetails.exception?.description ?? p.exceptionDetails.text}`);
    }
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
    const found = outlineOf(nodes);
    s.refs = found.refs;
    return found;
  }

  /** What every action returns: where the page is, what happened and what it looks like. */
  async function page(s: Screen, from = 0): Promise<string> {
    for (const [target, url] of tabs) {
      tabs.delete(target);
      s.notes.push(
        `A new tab was opened (${clean(url.startsWith(origin) ? url.slice(origin.length) : url) || "empty"}). It was closed; use open for a path of the app.`,
      );
      tell("Target.closeTarget", { targetId: target });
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

  async function open(a: Args): Promise<Screen> {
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
    return s;
  }

  async function type(s: Screen, a: Args) {
    if (a.text.length > 2000) throw new Error("text is at most 2000 characters.");
    const at = await locate(s, a.ref);
    await tap(s, at.x, at.y);
    await send("DOM.focus", { backendNodeId: at.node }, s.session);
    const all = { key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 };
    await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...all, commands: ["selectAll"] }, s.session);
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...all }, s.session);
    if (a.text) await send("Input.insertText", { text: a.text }, s.session);
    else await press(s, "Backspace");
    if (a.submit) await press(s, "Enter");
  }

  async function wait(s: Screen, a: Args) {
    const seconds = Math.min(Math.max(a.seconds ?? 10, 0), 60);
    const wanted = clean(a.text);
    if (!wanted) throw new Error("text must not be empty.");
    const end = Date.now() + seconds * 1000;
    for (;;) {
      const { words, lines } = await outline(s);
      if ((words.includes(wanted) || lines.join("\n").includes(wanted)) !== !!a.gone) return;
      if (Date.now() > end)
        throw new Error(
          `After ${seconds}s "${wanted}" ${a.gone ? "is still" : "is not"} on the page.\n${await page(s)}`,
        );
      await Bun.sleep(100);
    }
  }

  async function screenshot(s: Screen, name: string): Promise<Content[]> {
    const file = /^(?!(con|prn|aux|nul|com\d|lpt\d)(\.png)?$)([a-z0-9][a-z0-9_-]{0,60})(\.png)?$/i.exec(name)?.[3];
    if (!file) throw new Error('name is a short file name of letters, digits, "-" and "_".');
    const { data } = await send("Page.captureScreenshot", { format: "png" }, s.session);
    mkdirSync(o.shots, { recursive: true });
    writeFileSync(join(o.shots, `${file}.png`), Buffer.from(data, "base64"));
    return [...said(`Saved as ${file}.png.`), { type: "image", data, mimeType: "image/png" }];
  }

  async function call(tool: string, a: Args): Promise<Content[]> {
    if (tool === "problems") return said(problems.splice(0).join("\n") || "None.");
    if (!/^[\w-]{1,30}$/.test(a.screen)) throw new Error('screen is a short name of letters, digits, "-" and "_".');
    if (tool === "open") return said(await page(await open(a)));
    const s = screens.get(a.screen);
    if (!s) throw new Error(`No screen "${a.screen}" yet: open a path on it first.`);
    if (tool === "look") return said(await page(s, Math.max(0, a.from ?? 0)));
    if (tool === "screenshot") return screenshot(s, a.name);
    if (tool === "wait") {
      await wait(s, a);
      return said(await page(s));
    }
    if (tool === "click") {
      const at = await locate(s, a.ref);
      await tap(s, at.x, at.y);
    } else if (tool === "type") await type(s, a);
    else if (tool === "press") {
      if (!Object.hasOwn(KEYS, a.key)) throw new Error(`key is one of: ${Object.keys(KEYS).join(", ")}.`);
      await press(s, a.key);
    }
    await settle(s);
    return said(await page(s));
  }

  return { call, close };
}
