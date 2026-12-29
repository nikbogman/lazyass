// The API: reading threads over HTTP. It only listens on this computer, and only answers who has the key.
import { join } from "node:path";

import { version } from "../../package.json";
import { type ActionCode, ActionError, existing } from "../actions/shared.ts";
import { detailsOf, statusOf, statusOfAll } from "../actions/status.ts";
import { places } from "../run/queue.ts";
import { home, LEVELS, messageOf, RECIPES, screenshotDir, type State } from "../state.ts";
import { apiKey, isKey } from "./key.ts";
import { maskWorktrees } from "./mask.ts";
import { documentsOf, screenshotsOf, threadOf } from "./thread.ts";
import type { ApiError, Info, Thread, Threads } from "./types.ts";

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

/** The only way out for text: all of it is masked, JSON by each string in it. */
function send(body: string | object, init?: ResponseInit): Response {
  const mask = maskWorktrees();
  if (typeof body === "string") return new Response(mask(body), init);
  const json = JSON.stringify(body, (_, value: unknown) => (typeof value === "string" ? mask(value) : value));
  return new Response(json, { ...init, headers: { "Content-Type": "application/json; charset=utf-8" } });
}

const refusal = (code: ActionCode, message: string, status = STATUS[code]) =>
  send({ error: { code, message } } satisfies ApiError, { status });
const notFound = () => refusal("not_found", "There is nothing at this address.");

/** Every thread that can be shown, and the names of the others: one of those must not take the list with it. */
async function all(): Promise<Threads & Pick<Info, "damaged">> {
  const threads: Thread[] = [];
  const damaged: string[] = [];
  for (const f of await statusOfAll()) {
    try {
      if (f.kind === "damaged" || f.state.name !== f.name) damaged.push(f.name);
      else threads.push(threadOf(detailsOf(f.state, f.overlaps)));
    } catch {
      damaged.push(f.name);
    }
  }
  return { threads, damaged };
}

/** What `read` gives of one thread. If its files don't allow that, it is refused as damaged. */
async function ofThread<T>(name: string, read: (s: State) => T | Promise<T>): Promise<T> {
  try {
    const s = existing(name);
    if (s.name !== name) throw new Error(`The state in the folder ${name} is of ${s.name}.`);
    return await read(s);
  } catch (e) {
    if (e instanceof ActionError) throw e;
    console.error(e);
    throw new ActionError("failed", `[${name}] is damaged: its files can't be read.`, { cause: e });
  }
}

async function info(): Promise<Info> {
  const { damaged } = await all();
  const base = { version, recipes: [...RECIPES], levels: [...LEVELS], damaged };
  try {
    return { ...base, threads: places() };
  } catch (e) {
    return { ...base, settingsProblem: messageOf(e).replaceAll(join(home(), "config.toml"), "config.toml") };
  }
}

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

async function answer(request: Request): Promise<Response> {
  const parts = partsOf(new URL(request.url).pathname);
  if (request.method !== "GET") return refusal("invalid", "Only GET works at this address.", 405);
  const [, resource, name, kind, file, ...rest] = parts ?? [];
  if (resource === "info" && name === undefined) return send(await info());
  if (resource !== "threads" || rest.length) return notFound();
  if (name === undefined) return send({ threads: (await all()).threads } satisfies Threads);
  if (kind === undefined) return send(await ofThread(name, async () => threadOf(await statusOf({ name }))));
  if (kind === "documents" && file !== undefined) return ofThread(name, (s) => document(s, file));
  if (kind === "screenshots" && file !== undefined) return ofThread(name, (s) => screenshot(s, file));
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
