// The API: reading threads over HTTP. It only listens on this computer, and only answers who has the key.
import { join } from "node:path";

import { version } from "../../package.json";
import { type ActionCode, ActionError, existing } from "../actions/shared.ts";
import { detailsOf, statusOf, statusOfAll } from "../actions/status.ts";
import { places } from "../run/queue.ts";
import { LEVELS, messageOf, RECIPES, screenshotDir } from "../state.ts";
import { apiKey, isKey } from "./key.ts";
import { documentsOf, screenshotsOf, threadOf } from "./thread.ts";
import type { ApiError, Info, Threads } from "./types.ts";

type Handler = (request: Request) => Response | Promise<Response>;

const HEADERS = {
  "Content-Security-Policy": [
    "default-src 'none'",
    ...["script", "style", "font", "img", "connect"].map((kind) => `${kind}-src 'self'`),
    ...["base-uri", "form-action", "frame-ancestors"].map((rule) => `${rule} 'none'`),
  ].join("; "),
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer", // the first address has the key in it
};

const STATUS: Record<ActionCode, number> = {
  invalid: 400,
  not_found: 404,
  name_taken: 409,
  not_allowed: 409,
  project_problem: 422,
  failed: 500,
};

const refusal = (code: ActionCode, message: string, status = STATUS[code]) =>
  Response.json({ error: { code, message } } satisfies ApiError, { status });
const notFound = () => refusal("not_found", "There is nothing at this address.");

async function info(): Promise<Info> {
  const damaged = (await statusOfAll()).flatMap((f) => (f.kind === "damaged" ? f.name : []));
  const base = { version, recipes: [...RECIPES], levels: [...LEVELS], damaged };
  try {
    return { ...base, threads: places() };
  } catch (e) {
    return { ...base, settingsProblem: messageOf(e) };
  }
}

async function threads(): Promise<Threads> {
  const all = await statusOfAll();
  return { threads: all.flatMap((f) => (f.kind === "feature" ? threadOf(detailsOf(f.state, f.overlaps)) : [])) };
}

/** Both only give what the thread's own list has, so no name can lead out of its folder. */
function document(name: string, file: string): Response {
  const text = documentsOf(existing(name)).get(file);
  return text === undefined
    ? notFound()
    : new Response(text, { headers: { "Content-Type": "text/markdown; charset=utf-8" } });
}

async function screenshot(name: string, file: string): Promise<Response> {
  if (!screenshotsOf(existing(name).name).includes(file)) return notFound();
  const picture = Bun.file(join(screenshotDir(name), file));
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

async function answer(request: Request): Promise<Response> {
  const parts = partsOf(new URL(request.url).pathname);
  if (request.method !== "GET") return refusal("invalid", "Only GET works at this address.", 405);
  const [, resource, name, kind, file, ...rest] = parts ?? [];
  if (resource === "info" && name === undefined) return Response.json(await info());
  if (resource !== "threads" || rest.length) return notFound();
  if (name === undefined) return Response.json(await threads());
  if (kind === undefined) return Response.json(threadOf(await statusOf({ name })));
  if (kind === "documents" && file !== undefined) return document(name, file);
  if (kind === "screenshots" && file !== undefined) return screenshot(name, file);
  return notFound();
}

/** Everything that goes wrong becomes an answer. What the user can't act on is only in the server's own output. */
async function safely(respond: () => Response | Promise<Response>): Promise<Response> {
  try {
    return await respond();
  } catch (e) {
    if (e instanceof ActionError) return refusal(e.code, e.message);
    console.error(e);
    return refusal("failed", "Something went wrong. The details are where the server was started.");
  }
}

/**
 * Starts the server, on a free port with `port: 0`. `page` answers what is not under `/v1`, behind the same checks.
 * It is a function because Bun serves an HTML import in `routes` by itself, without them.
 * Opening `<url>/?key=<key>` once lets a browser in: a cookie remembers the key.
 */
export function serveApi(o: { port: number; page?: Handler }) {
  const key = apiKey();

  async function respond(request: Request, port: number): Promise<Response> {
    // A website can point its own name at this machine, or send requests here from its page.
    const host = request.headers.get("host");
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)
      return refusal("not_allowed", "This address is not the server's own.", 403);
    const origin = request.headers.get("origin");
    if (origin !== null && origin !== `http://${host}`)
      return refusal("not_allowed", "Requests from other websites are refused.", 403);

    const url = new URL(request.url);
    const cookie = `lazyass-${port}`; // browsers send a cookie to every port, so each server has its own
    const inLink = request.method === "GET" && url.pathname === "/" ? url.searchParams.get("key") : null;
    if (isKey(inLink, key)) {
      url.searchParams.delete("key");
      const headers = {
        Location: `/${url.search}`,
        "Set-Cookie": `${cookie}=${key}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict`,
      };
      return new Response(null, { status: 303, headers });
    }
    const bearer = /^Bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
    const remembered = new Bun.CookieMap(request.headers.get("cookie") ?? "").get(cookie);
    if (!isKey(bearer, key) && !isKey(remembered, key))
      return refusal("not_allowed", "The key is missing or wrong. Open the page with: lazyass app", 401);

    if (url.pathname === "/v1" || url.pathname.startsWith("/v1/")) return answer(request);
    return o.page ? o.page(request) : notFound();
  }

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: o.port,
    development: false,
    async fetch(request, { port }) {
      const response = await safely(() => respond(request, port!));
      for (const [name, value] of Object.entries(HEADERS)) response.headers.set(name, value);
      if (!response.headers.has("Cache-Control")) response.headers.set("Cache-Control", "no-store");
      return response;
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, key, stop: () => server.stop(true) };
}
