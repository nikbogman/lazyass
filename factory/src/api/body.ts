// Checks what is sent to the API, with one parser per request.
import { isLevel, type Level, LEVELS } from "../config.ts";
import { ActionError } from "../errors.ts";
import { type Check, isFlag, isNumber, isTable, isText, oneOf } from "../guards.ts";
import { type Recipe, RECIPES } from "../state.ts";
import type { EmptyRequest, MessageRequest, PauseRequest, SettingsRequest, StartRequest } from "./types.ts";

type Field<T> = { is: Check<T>; must: string };

const optional = <T>({ is, must }: Field<T>): Field<T | undefined> => ({
  is: (v): v is T | undefined => v === undefined || is(v),
  must,
});

function bad(why: string): never {
  throw new ActionError("invalid", why);
}

/** It doesn't compile when a field of T is left out. A field that T doesn't have is refused. */
const parser =
  <T extends object>(fields: { [K in keyof T]-?: Field<T[K]> }) =>
  (text: string): T => {
    const all = Object.entries<Field<unknown>>(fields);
    const wrong = (v: Record<string, unknown>) => all.find(([key, { is }]) => !is(v[key]));
    const isRight = (v: Record<string, unknown>): v is Record<string, unknown> & T => !wrong(v);
    let v: unknown;
    try {
      v = JSON.parse(text);
    } catch {
      return bad("The body is not valid JSON.");
    }
    if (!isTable(v)) return bad("The body must be a JSON object.");
    for (const key of Object.keys(v)) if (!Object.hasOwn(fields, key)) bad(`Unknown field "${key}".`);
    if (isRight(v)) return v;
    const [key, { must }] = wrong(v)!;
    return bad(`"${key}" must be ${must}.`);
  };

const text: Field<string> = { is: isText, must: "text" };
const words: Field<string> = { is: (v): v is string => isText(v) && v.trim() !== "", must: "text that is not empty" };
const uuid: Field<string> = {
  is: (v): v is string => isText(v) && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v),
  must: "a UUID in small letters",
};

export const startRequest = parser<StartRequest & { recipe?: Recipe; level?: Level }>({
  id: uuid,
  project: text,
  request: words,
  name: optional(text),
  context: optional(text),
  recipe: optional({ is: oneOf(RECIPES), must: `one of: ${RECIPES.join(", ")}` }),
  level: optional({ is: isLevel, must: `one of: ${LEVELS.join(", ")}` }),
  from: optional(text),
});
export const messageRequest = parser<MessageRequest>({ id: uuid, text: words });
export const pauseRequest = parser<PauseRequest>({ now: optional({ is: isFlag, must: "true or false" }) });
export const settingsRequest = parser<SettingsRequest>({
  threads: {
    is: (v): v is number => isNumber(v) && Number.isSafeInteger(v) && v >= 1,
    must: "a whole number of 1 or more",
  },
});
export const emptyRequest = parser<EmptyRequest>({});
