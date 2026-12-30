// Asking the server to do something, and the words for when it doesn't.
import type { ApiError, ErrorCode, ThreadAction } from "../../factory/src/api/types.ts";
import { type Check, isText, oneOf, shape } from "../../factory/src/guards.ts";
import { isChanged, take, threadNow } from "./live.ts";

/**
 * `offline`: no answer came, also because the page was reloaded. Whether the server did it is not known, so the same is
 * sent again with the same `id`. `too_long` and `logged_out` are the page's own too: the server's code is the same for
 * other reasons.
 */
export type Failure = { code: ErrorCode | "offline" | "too_long" | "logged_out"; message: string };
export const NO_ANSWER: Failure = { code: "offline", message: "" };
export type Answer = { isDone: true; name: string; note?: string } | { isDone: false; why: Failure };

const CODES = ["invalid", "not_found", "name_taken", "not_allowed", "project_problem", "failed"] as const;
const isRefusal = shape<ApiError>({ error: shape({ code: oneOf(CODES), message: isText }) });
export const isFailure = shape<Failure>({
  code: oneOf([...CODES, "offline", "too_long", "logged_out"]),
  message: isText,
});

function whyRefused(status: number, answer: unknown): Failure {
  const { code, message }: Failure = isRefusal(answer)
    ? answer.error
    : { code: "failed", message: "Something went wrong." };
  if (status === 413) return { code: "too_long", message };
  if (status === 401) return { code: "logged_out", message };
  // The request itself was refused, which says nothing about the thread.
  return { code: status === 403 ? "failed" : code, message };
}

/** Never throws. */
export async function ask<T>(
  o: { method: "POST" | "PATCH"; path: string; body: object },
  is: Check<T>,
): Promise<{ isDone: true; said: T } | { isDone: false; why: Failure }> {
  let status: number;
  let answer: unknown;
  try {
    const headers = { "Content-Type": "application/json" };
    const response = await fetch(`/v1${o.path}`, { method: o.method, headers, body: JSON.stringify(o.body) });
    status = response.status;
    answer = await response.json();
  } catch {
    return { isDone: false, why: NO_ANSWER };
  }
  return is(answer) ? { isDone: true, said: answer } : { isDone: false, why: whyRefused(status, answer) };
}

/** `name`: the thread it is about, which is shown as changed before the live updates tell so. */
export async function post(path: string, body: object, name?: string): Promise<Answer> {
  const before = name === undefined ? undefined : threadNow(name);
  const answer = await ask({ method: "POST", path: `/threads${path}`, body }, isChanged);
  if (!answer.isDone) return answer;
  const { thread, note } = answer.said;
  take(thread, before);
  return { isDone: true, name: thread.name, note };
}

export type Asked = "start" | "clean" | "settings" | ThreadAction;

const NOT: Record<Asked, string> = {
  start: "Not started",
  clean: "Not removed",
  settings: "Not changed",
  message: "Not sent",
  pause: "Not paused",
  resume: "Not resumed",
  update: "Not updated",
  cancel: "Not cancelled",
};
/** An update and a message have many reasons, and the server says which. */
const NOT_ALLOWED: Record<Exclude<Asked, "update" | "message">, string> = {
  start: "the thread it builds on can't be used.",
  clean: "nothing can be removed now.",
  settings: "it can't be changed now.",
  pause: "nothing is running.",
  resume: "there is nothing to resume.",
  cancel: "this thread is finished already.",
};

/** What did not happen, and why. */
export function wordsFor(asked: Asked, { code, message }: Failure): string {
  if (asked === "start" && code === "offline") return "No answer came, so this may have started.";
  if (asked === "clean" && code === "offline") return "No answer came, so some may be removed already.";
  // The server says first which thread it is about, and that it was not done.
  const said = message.replace(/^\[[^\]]*\] (not [a-z]+( yet)?: )?/, "");
  const why = () => {
    switch (code) {
      case "offline":
        return "no connection.";
      case "too_long":
        return "it is too long. Make it shorter.";
      case "logged_out":
        return "this browser is not logged in. Open the page again with: lazyass app. Then try again here.";
      case "invalid":
        return "it can't be read. Try it in other words.";
      case "not_found":
        return asked === "start" ? "this project is not connected anymore." : "this thread is gone.";
      case "name_taken":
        return "there is a thread with this name already.";
      case "not_allowed":
        if (asked === "update") return said;
        // It was stuck or had ended, and by the time this is shown it may take messages again.
        if (asked === "message") return said.startsWith("this thread ") ? "this thread took no messages then." : said;
        return NOT_ALLOWED[asked];
      case "project_problem":
      case "failed":
        return said;
    }
  };
  return `${NOT[asked]}: ${why()}`;
}

/** Whether the same again can end differently. */
export const canTryAgain = ({ code }: Failure) =>
  code === "offline" || code === "failed" || code === "project_problem" || code === "logged_out";
