// The API: threads over HTTP. It only listens on this computer unless told otherwise, and only answers who has the key.
import { isIP } from "node:net";
import { join } from "node:path";

import { connection, isService } from "../actions/connections.ts";
import { needsRevival } from "../actions/shared.ts";
import { home, ROOT, screenshotDir } from "../paths.ts";
import { exec } from "../process.ts";
import type { State } from "../state.ts";
import { notFound, refusal, report, safely, send } from "./answer.ts";
import { liveUpdates } from "./events.ts";
import { apiKey, isKey, random, takeTicket } from "./key.ts";
import { all, allProjects, info, ofThread, thread } from "./read.ts";
import { documentsOf, screenshotsOf } from "./thread.ts";
import type { Connection, Threads } from "./types.ts";

type Live = ReturnType<typeof liveUpdates>;
type Handler = (request: Request) => Response | Promise<Response>;

const HEADERS = {
  "Content-Security-Policy": [
    "default-src 'none'",
    ...["script", "style", "font", "img", "connect"].map((kind) => `${kind}-src 'self'`),
    ...["base-uri", "form-action", "frame-ancestors"].map((rule) => `${rule} 'none'`),
  ].join("; "),
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer", // the first address may have the key in it
};

/** Both only give what the thread's own list has, so no name can lead out of its folder. */
function document(s: State, file: string): Response {
  const text = documentsOf(s).get(file);
  return text === undefined ? notFound() : send(text, { headers: { "Content-Type": "text/markdown; charset=utf-8" } });
}

async function screenshot(s: State, file: string): Promise<Response> {
  if (!screenshotsOf(s.name).includes(file)) return notFound();
  const picture = Bun.file(join(screenshotDir(s.name), file));
  // A new check in the app removes the old ones.
  return (await picture.exists()) ? new Response(picture, { headers: { "Content-Type": "image/png" } }) : notFound();
}

/** The parts of a path, decoded one by one: an encoded "/" stays inside its part. */
function partsOf(pathname: string): string[] | undefined {
  try {
    return pathname.split("/").slice(1).map(decodeURIComponent);
  } catch {
    return undefined;
  }
}

/**
 * Lets `act.ts` do it in a process of its own, which ends right after. Actions wait for locks in a way that stops
 * everything else in their process, and a run must not have the server as its parent, or it could end with it.
 */
async function apart(parts: string[], body = "{}"): Promise<Response> {
  const cmd = [process.execPath, join(ROOT, "src", "api", "act.ts"), ...parts];
  const r = await exec(cmd, { cwd: home(), input: body, timeoutMs: 30 * 60_000 });
  if (r.err.trim()) report(r.err.trim());
  const [, status, json] = /^(\d{3})\n([^]*)$/.exec(r.out) ?? [];
  if (!status) throw new Error(`${parts.join(" ")} ended without an answer, with exit code ${r.code}.`);
  return new Response(json, {
    status: Number(status),
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

let reviving = false;
/** Starts the queued threads again that lost their process, say in a reboot. Nothing waits for it. */
function reviveLost() {
  if (reviving || !needsRevival()) return;
  reviving = true;
  void apart(["revive"])
    .catch(report)
    .finally(() => (reviving = false));
}

const MAX_BODY = 1024 * 1024;

/** The body as text, or why it is refused. */
async function bodyOf(request: Request): Promise<string | Response> {
  const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (type !== "application/json") return refusal("invalid", "Send JSON, with Content-Type: application/json.", 415);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_BODY) return refusal("invalid", "That is too much text: 1 MB is the limit.", 413);
    chunks.push(chunk);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    return refusal("invalid", "The body is not UTF-8 text.");
  }
}

/** The methods that work at an address, or nothing if there is no such address. */
function methodsAt([resource, name, kind, file, ...rest]: string[]): string[] | undefined {
  if (rest.length) return;
  if (name === undefined) {
    const at = {
      events: ["GET"],
      info: ["GET"],
      projects: ["GET"],
      threads: ["GET", "POST"],
      clean: ["POST"],
      settings: ["PATCH"],
    };
    return new Map(Object.entries(at)).get(resource ?? "");
  }
  if (resource === "connections") return isService(name) && kind === undefined ? ["GET"] : undefined;
  if (resource !== "threads") return;
  if (kind === undefined) return ["GET"];
  if (file !== undefined) return kind === "documents" || kind === "screenshots" ? ["GET"] : undefined;
  return ["messages", "pause", "resume", "cancel", "update"].includes(kind) ? ["POST"] : undefined;
}

async function read([resource, name, kind, file = ""]: string[]): Promise<Response> {
  if (resource === "info") return send(await info());
  if (isService(name) && resource === "connections") return send({ is: await connection(name) } satisfies Connection);
  if (resource === "projects") return send(await allProjects());
  reviveLost();
  if (name === undefined) return send({ threads: (await all()).threads } satisfies Threads);
  if (kind === undefined) return send(await ofThread(name, () => thread(name)));
  return ofThread(name, (s) => (kind === "documents" ? document(s, file) : screenshot(s, file)));
}

async function answer(request: Request, server: Bun.Server<undefined>, live: Live): Promise<Response> {
  const parts = partsOf(new URL(request.url).pathname)?.slice(1);
  const methods = parts && methodsAt(parts);
  if (!methods) return notFound();
  if (!methods.includes(request.method))
    return refusal("invalid", `Only ${methods.join(" and ")} works at this address.`, 405);
  const body = request.method === "GET" ? undefined : await bodyOf(request);
  if (body instanceof Response) return body;
  // An action may take minutes, and Bun gives up after 10 seconds of silence. Only now: a body has to arrive in time.
  server.timeout(request, 0);
  if (parts[0] === "events") return live.listen(request);
  if (body === undefined) return read(parts);
  if (parts[1] !== undefined) await ofThread(parts[1], () => undefined); // it exists, and is not damaged
  return apart(parts, body);
}

/**
 * Whether a proxy may send this Host: the public name, or the address by which it reaches this server. A website can
 * point a name of its own here, but never an address.
 */
function isOfProxy(host: string, publicUrl: string): boolean {
  if (host === new URL(publicUrl).host) return true;
  const name = /^(?:\[([^\]]+)\]|([^:]+))(?::\d+)?$/.exec(host);
  return isIP(name?.[1] ?? name?.[2] ?? "") !== 0;
}

/**
 * Starts the server, on a free port with `port: 0`. `page` answers what is not under `/v1`, behind the same checks.
 * It is a function because Bun serves an HTML import in `routes` by itself, without them.
 * Opening `<url>/?ticket=<ticket>` lets a browser in until this server stops. `?key=<key>` does the same.
 *
 * `publicUrl` is the https origin of a proxy in front, and `listen` the address where that proxy reaches this server.
 * A browser that comes through it stays logged in after a restart, until the key changes.
 */
export function serveApi(o: { port: number; page?: Handler; listen?: string; publicUrl?: string }) {
  const key = apiKey();
  // What the cookie holds. Not the key: whatever has this port after the server gets the cookie from an open tab.
  const localSession = random();
  // That can't happen to the cookie of the public address, which only goes to the proxy.
  const publicSession = o.publicUrl && new Bun.CryptoHasher("sha256", key).update(o.publicUrl).digest("hex");
  const live = liveUpdates(reviveLost);

  async function respond(request: Request, server: Bun.Server<undefined>): Promise<Response> {
    const port = server.port!;
    // A website can point its own name at this machine, or send requests here from its page.
    const host = request.headers.get("host") ?? "";
    const isLocal = host === `127.0.0.1:${port}` || host === `localhost:${port}`;
    if (!isLocal && !(o.publicUrl && isOfProxy(host, o.publicUrl)))
      return refusal("not_allowed", "This address is not the server's own.", 403);
    const origin = request.headers.get("origin");
    if (origin !== null && origin !== o.publicUrl && !(isLocal && origin === `http://${host}`))
      return refusal("not_allowed", "Requests from other websites are refused.", 403);

    const url = new URL(request.url);
    const session = isLocal || !publicSession ? localSession : publicSession;
    const cookie = `lazyass-${port}`; // browsers send a cookie to every port, so each server has its own
    const inLink = request.method === "GET" && url.pathname === "/" ? url.searchParams : undefined;
    const hasTicket = !!inLink && takeTicket(port, inLink.get("ticket"));
    if (inLink && (hasTicket || isKey(inLink.get("key"), key))) {
      inLink.delete("key");
      inLink.delete("ticket");
      const to = `/${url.search}`;
      // Kept when the browser is closed. A local one is of no use after this server.
      const login = `${cookie}=${session}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict${isLocal ? "" : "; Secure"}`;
      // A browser that comes from a file would not send the new cookie after a redirect: that counts as the file's.
      if (hasTicket)
        return new Response("Opening the page", { headers: { Refresh: `0; url=${to}`, "Set-Cookie": login } });
      return new Response(null, { status: 303, headers: { Location: to, "Set-Cookie": login } });
    }
    const bearer = /^Bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
    const remembered = new Bun.CookieMap(request.headers.get("cookie") ?? "").get(cookie);
    if (!isKey(bearer, key) && !isKey(remembered, session))
      return refusal("not_allowed", "Not logged in, or not anymore. Open the page with: lazyass app", 401);

    if (url.pathname === "/v1" || url.pathname.startsWith("/v1/")) return answer(request, server, live);
    return o.page ? o.page(request) : notFound();
  }

  const server = Bun.serve({
    hostname: o.listen ?? "127.0.0.1",
    port: o.port,
    development: false,
    async fetch(request, server) {
      const response = await safely(() => respond(request, server));
      for (const [name, value] of Object.entries(HEADERS)) response.headers.set(name, value);
      if (!response.headers.has("Cache-Control")) response.headers.set("Cache-Control", "no-store");
      return response;
    },
  });
  reviveLost();
  const stop = () => {
    live.stop();
    return server.stop(true);
  };
  return { url: `http://127.0.0.1:${server.port}`, key, stop };
}
