// The requests that are being started, or could not be. Each is kept in the browser until its thread is there, apart
// from what the user types meanwhile.
import type { StartRequest } from "../../factory/src/api/types.ts";
import { isNumber, isText, maybe, shape } from "../../factory/src/guards.ts";
import { type Answer, type Failure, post } from "./send.ts";
import { allStored, forget, shared, store } from "./storage.ts";

/** `sent`: what was sent last. The same again keeps its `id`, so it starts nothing twice. */
export type Draft = Pick<StartRequest, "request" | "recipe" | "level" | "from"> & {
  sent?: { id: string; what: string };
};
export const isDraft = shape<Draft>({
  request: isText,
  recipe: maybe(isText),
  level: maybe(isText),
  from: maybe(isText),
  sent: maybe(shape({ id: isText, what: isText })),
});
export const BLANK: Draft = { request: "" };
/** Where the request is kept that is being written for this project. */
export const draftKey = (project: string) => `request:${project}`;

type Start = { id: string; project: string; draft: Draft; at: number };
const isStart = shape<Start>({ id: isText, project: isText, draft: isDraft, at: isNumber });
/** `why` is missing after a reload. */
export type Unstarted = Start & { isSending: boolean; why?: Failure };

const PREFIX = "start:";
const starts = shared<Unstarted[]>(allStored(PREFIX, isStart).map((one) => ({ ...one, isSending: false })));
const without = (id: string) => starts.get().filter((one) => one.id !== id);

export async function start(draft: Draft, asked: Omit<StartRequest, "id">): Promise<Answer> {
  const what = JSON.stringify(asked);
  const id = draft.sent?.what === what ? draft.sent.id : crypto.randomUUID();
  const one: Start = { id, project: asked.project, draft: { ...draft, sent: { id, what } }, at: Date.now() };
  store(PREFIX + id, one);
  starts.set([...without(id), { ...one, isSending: true }]);
  const answer = await post("", { id, ...asked } satisfies StartRequest);
  if (answer.isDone) {
    drop(id);
    forget(draftKey(asked.project), one.draft); // another tab may have taken it back
  } else starts.set([...without(id), { ...one, isSending: false, why: answer.why }]);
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
