// Asking the server to do something, and the words for when it doesn't.
import type { ApiError, ErrorCode, ThreadAction } from "../../factory/src/api/types.ts";
import { isText, oneOf, shape } from "../../factory/src/guards.ts";
import { isChanged, take, threadNow } from "./live.ts";

/**
 * `offline`: no answer came. Whether the server did it is not known, so the same is sent again with the same `id`.
 * `unknown`: the page was reloaded before the answer came. `too_long` and `logged_out` are the page's own too: the
 * server's code is the same for other reasons.
 */
export type Failure = { code: ErrorCode | "offline" | "unknown" | "too_long" | "logged_out"; message: string };
export type Answer = { isDone: true; name: string; note?: string } | { isDone: false; why: Failure };

const CODES = ["invalid", "not_found", "name_taken", "not_allowed", "project_problem", "failed"] as const;
const isRefusal = shape<ApiError>({ error: shape({ code: oneOf(CODES), message: isText }) });
export const isFailure = shape<Failure>({
  code: oneOf([...CODES, "offline", "unknown", "too_long", "logged_out"]),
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

/** Never throws. `name`: the thread it is about, which is shown as changed before the live updates tell so. */
export async function post(path: string, body: object, name?: string): Promise<Answer> {
  const before = name === undefined ? undefined : threadNow(name);
  let status: number;
  let answer: unknown;
  try {
    const headers = { "Content-Type": "application/json" };
    const response = await fetch(`/v1/threads${path}`, { method: "POST", headers, body: JSON.stringify(body) });
    status = response.status;
    answer = await response.json();
  } catch {
    return { isDone: false, why: { code: "offline", message: "" } };
  }
  if (isChanged(answer)) {
    take(answer.thread, before);
    return { isDone: true, name: answer.thread.name, note: answer.note };
  }
  return { isDone: false, why: whyRefused(status, answer) };
}

export type Asked = "start" | ThreadAction;

const NOT: Record<Asked, string> = {
  start: "Not started",
  message: "Not sent",
  pause: "Not paused",
  resume: "Not resumed",
  update: "Not updated",
  cancel: "Not cancelled",
};
const NOT_ALLOWED: Record<Asked, string> = {
  start: "the thread it builds on can't be used.",
  message: "this thread has ended.",
  pause: "nothing is running.",
  resume: "there is nothing to resume.",
  update: "there is nothing new for it on main, or it can't be brought in safely.",
  cancel: "this thread is finished already.",
};

/** What did not happen, and why. */
export function wordsFor(asked: Asked, { code, message }: Failure): string {
  if (code === "unknown")
    return "The page was reloaded before the answer came, so this may have started. Starting it again makes no second one.";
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
        return NOT_ALLOWED[asked];
      case "project_problem":
      case "failed":
        // The server says first which thread it is about, and that it was not done.
        return message.replace(/^\[[^\]]*\] (not [a-z]+( yet)?: )?/, "");
    }
  };
  return `${NOT[asked]}: ${why()}`;
}

/** Whether the same again can end differently. */
export const canTryAgain = ({ code }: Failure) =>
  code === "offline" || code === "failed" || code === "project_problem" || code === "logged_out";
