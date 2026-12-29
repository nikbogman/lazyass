// The requests that are being started, or could not be. Each is kept in the tab until its thread is there, apart
// from what the user types meanwhile.
import type { StartRequest } from "../../factory/src/api/types.ts";
import { isNumber, isText, maybe, shape } from "../../factory/src/guards.ts";
import { type Answer, type Failure, isFailure, post } from "./send.ts";
import { allStored, shared, store } from "./storage.ts";

/** `id`: a new one with each change. `sent`: what was sent last. The same again keeps that `id`, so it starts nothing twice. */
export type Draft = Pick<StartRequest, "id" | "request" | "recipe" | "level" | "from"> & {
  sent?: { id: string; what: string };
};
export const isDraft = shape<Draft>({
  id: isText,
  request: isText,
  recipe: maybe(isText),
  level: maybe(isText),
  from: maybe(isText),
  sent: maybe(shape({ id: isText, what: isText })),
});
export const BLANK: Draft = { id: "", request: "" };
/** Where the request is kept that is being written for this project. */
export const draftKey = (project: string) => `request:${project}`;

/** `why`: missing while it is being sent. */
type Start = { id: string; project: string; draft: Draft; at: number; why?: Failure };
const isStart = shape<Start>({ id: isText, project: isText, draft: isDraft, at: isNumber, why: maybe(isFailure) });

const PREFIX = "start:";
const UNKNOWN: Failure = { code: "unknown", message: "" };
const starts = shared<Start[]>(allStored(PREFIX, isStart).map((one) => ({ why: UNKNOWN, ...one })));
const without = (id: string) => starts.get().filter((one) => one.id !== id);
function keep(one: Start) {
  store(PREFIX + one.id, one);
  starts.set([...without(one.id), one]);
}

export async function start(draft: Draft, asked: Omit<StartRequest, "id">): Promise<Answer> {
  const what = JSON.stringify(asked);
  const id = draft.sent?.what === what ? draft.sent.id : draft.id;
  const one: Start = { id, project: asked.project, draft: { ...draft, sent: { id, what } }, at: Date.now() };
  keep(one);
  const answer = await post("", { id, ...asked } satisfies StartRequest);
  if (answer.isDone) drop(id);
  else keep({ ...one, why: answer.why });
  return answer;
}

/** The last one first. */
export const useStarts = (project: string) =>
  starts
    .use()
    .filter((one) => one.project === project)
    .sort((a, b) => b.at - a.at);

export function drop(id: string) {
  store(PREFIX + id);
  starts.set(without(id));
}
