// Refusals, and what an error says.
export type ActionCode = "invalid" | "not_found" | "name_taken" | "not_allowed" | "project_problem" | "failed";

/**
 * A refusal: what was asked can't be done, and why. Any other error is unexpected.
 * `text` goes to whoever asked over HTTP, so it holds only words of lazyass itself: no output of a program, no path of
 * this machine and no address. With any of those there is a `full` message too, which the command prints instead.
 */
export class ActionError extends Error {
  constructor(
    readonly code: ActionCode,
    readonly text: string,
    options: ErrorOptions & { full?: string } = {},
  ) {
    super(options.full ?? text, options);
    this.name = "ActionError";
  }
}

export const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
export const hasCode = (e: unknown, code: string) => e instanceof Error && "code" in e && e.code === code;
