// How the API answers: JSON or text without the paths of worktrees, and one form for everything that goes wrong.
import { type ActionCode, ActionError } from "../actions/shared.ts";
import { maskWorktrees } from "./mask.ts";
import type { ApiError } from "./types.ts";

const STATUS: Record<ActionCode, number> = {
  invalid: 400,
  not_found: 404,
  name_taken: 409,
  not_allowed: 409,
  project_problem: 422,
  failed: 500,
};

/** JSON with each string in it masked. */
export function jsonOf(body: object): string {
  const mask = maskWorktrees();
  return JSON.stringify(body, (_, value: unknown) => (typeof value === "string" ? mask(value) : value));
}

/** The way out for text, except for live updates, which use `jsonOf` too: all of it is masked. */
export function send(body: string | object, init?: ResponseInit): Response {
  if (typeof body === "string") return new Response(maskWorktrees()(body), init);
  return new Response(jsonOf(body), { ...init, headers: { "Content-Type": "application/json; charset=utf-8" } });
}

export const refusal = (code: ActionCode, message: string, status = STATUS[code]) =>
  send({ error: { code, message } } satisfies ApiError, { status });
export const notFound = () => refusal("not_found", "There is nothing at this address.");

/**
 * The server's own output. What a program said may quote an address with a password in it, and a password may hold
 * anything, so all between the first "://" of a line and its last "@" is left out.
 */
export const report = (what: unknown) =>
  console.error((typeof what === "string" ? what : Bun.inspect(what)).replace(/:\/\/.*@/g, "://***@"));

const DETAILS = "The details are where the server was started.";

/** What goes out of a refusal. If there is more to it, that is reported. */
export function textOf(e: ActionError): string {
  if (e.message === e.text) return e.text;
  report(e.message);
  return `${e.text.replace(/([^.])$/, "$1.")} ${DETAILS}`;
}

/** Everything that goes wrong becomes an answer. What the user can't act on is only in the server's own output. */
export async function safely(respond: () => Response | Promise<Response>): Promise<Response> {
  try {
    return await respond();
  } catch (e) {
    if (e instanceof ActionError) return refusal(e.code, textOf(e));
    report(e);
    return refusal("failed", `Something went wrong. ${DETAILS}`);
  }
}
