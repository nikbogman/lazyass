// An installed Chromium, driven over the DevTools protocol.
// The protocol goes over pipes, not a port: nothing else can connect, and the browser exits when this process does.
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { killTree } from "../process.ts";
import type { Options } from "./browser-tools.ts";

export function findBrowser(): string {
  const env = process.env;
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

// Bun.connect takes an open pipe too, but its overloads leave that out.
const connect = (pipe: Bun.FdSocketOptions) => Bun.connect(pipe as any);

/** `on.start` is called before a browser starts: nothing of the last one is there anymore. */
export function chromium(
  o: Pick<Options, "hosts" | "profile">,
  on: { start: () => void; event: (method: string, params: any, session?: string) => void },
) {
  const waiting = new Map<number, { done: (v: any) => void; fail: (e: Error) => void }>();
  let child: Bun.Subprocess | undefined;
  let input: Bun.Socket | undefined;
  let unsent: Buffer = Buffer.alloc(0);
  let id = 0;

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

  /** Without waiting for the answer, or for whether it worked. */
  const tell = (method: string, params?: object, sessionId?: string) =>
    void send(method, params, sessionId).catch(() => {});

  function kill() {
    const pid = child?.pid;
    child = undefined;
    if (!pid) return;
    if (process.platform === "win32") return killTree(pid);
    try {
      process.kill(-pid, "SIGKILL"); // its own process group
    } catch {
      // already gone
    }
  }

  /** Call when the server ends: no browser and no profile stay behind. */
  async function close() {
    const browser = child;
    if (!browser) return;
    // Asked first, it ends its own processes and lets go of the profile. Killed if it doesn't.
    tell("Browser.close");
    await Promise.race([browser.exited, Bun.sleep(2000)]);
    await kill();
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
    on.start();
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
        if (message.id === undefined) on.event(message.method, message.params, message.sessionId);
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

  return { send, tell, launch, close };
}
