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

/** The only way out for text: all of it is masked, JSON by each string in it. */
export function send(body: string | object, init?: ResponseInit): Response {
  const mask = maskWorktrees();
  if (typeof body === "string") return new Response(mask(body), init);
  const json = JSON.stringify(body, (_, value: unknown) => (typeof value === "string" ? mask(value) : value));
  return new Response(json, { ...init, headers: { "Content-Type": "application/json; charset=utf-8" } });
}

export const refusal = (code: ActionCode, message: string, status = STATUS[code]) =>
  send({ error: { code, message } } satisfies ApiError, { status });
export const notFound = () => refusal("not_found", "There is nothing at this address.");

/** Everything that goes wrong becomes an answer. What the user can't act on is only in the server's own output. */
export async function safely(respond: () => Response | Promise<Response>): Promise<Response> {
  try {
    return await respond();
  } catch (e) {
    if (e instanceof ActionError) return refusal(e.code, e.message);
    console.error(e);
    return refusal("failed", "Something went wrong. The details are where the server was started.");
  }
}
