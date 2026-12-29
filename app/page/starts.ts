// The requests that are being started, or could not be. Each is kept in the tab until its thread is there, apart
// from what the user types meanwhile.
import type { StartRequest } from "../../factory/src/api/types.ts";
import { isNumber, isText, maybe, shape } from "../../factory/src/guards.ts";
import { type Failure, isFailure, NO_ANSWER, post } from "./send.ts";
import { allStored, shared, store } from "./storage.ts";

/**
 * `id`: a new one with each change. `sent`: what was sent last. The same again keeps that `id`, so it starts nothing twice.
 * `why`: it could not be started.
 */
export type Draft = Pick<StartRequest, "id" | "request" | "recipe" | "level" | "from"> & {
  sent?: { id: string; what: string };
  why?: Failure;
};
export const isDraft = shape<Draft>({
  id: isText,
  request: isText,
  recipe: maybe(isText),
  level: maybe(isText),
  from: maybe(isText),
  sent: maybe(shape({ id: isText, what: isText })),
  why: maybe(isFailure),
});
export const BLANK: Draft = { id: "", request: "" };
/** Where the request is kept that is being written for this project. */
export const draftKey = (project: string) => `request:${project}`;

/** Its draft has no `why` while it is being sent. */
export type Start = { id: string; project: string; draft: Draft; at: number };
const isStart = shape<Start>({ id: isText, project: isText, draft: isDraft, at: isNumber });

const PREFIX = "start:";
const starts = shared<Start[]>(
  allStored(PREFIX, isStart).map((one) => ({ ...one, draft: { why: NO_ANSWER, ...one.draft } })),
);
const without = (id: string) => starts.get().filter((one) => one.id !== id);
function keep(one: Start) {
  store(PREFIX + one.id, one);
  starts.set([...without(one.id), one]);
}

type Asked = Omit<StartRequest, "id">;
export const isSame = ({ sent }: Draft, asked: Asked) => sent?.what === JSON.stringify(asked);

/** The name of its thread, or what could not be started. */
export async function start(draft: Draft, asked: Asked): Promise<string | Start> {
  const id = draft.sent && isSame(draft, asked) ? draft.sent.id : draft.id;
  const sending: Draft = { ...draft, sent: { id, what: JSON.stringify(asked) }, why: undefined };
  const one: Start = { id, project: asked.project, draft: sending, at: Date.now() };
  keep(one);
  const answer = await post("", { id, ...asked } satisfies StartRequest);
  if (answer.isDone) {
    drop(id);
    return answer.name;
  }
  const failed = { ...one, draft: { ...sending, why: answer.why } };
  keep(failed);
  return failed;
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
