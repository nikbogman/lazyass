// What Settings changes on the computer. It goes on when the user leaves the screen, so it is kept outside of it.
import type { Cleaned, Info } from "../../factory/src/api/types.ts";
import { isNumber, isText, listOf, maybe, oneOf, shape } from "../../factory/src/guards.ts";
import { isInfo, takeInfo } from "./live.ts";
import { ask, type Failure } from "./send.ts";
import { shared } from "./storage.ts";

/** `wanted`: how many threads at once the user chose, until the server has it or refused it. */
const places = shared<{ wanted?: number; why?: Failure }>({});
export const usePlaces = places.use;

let isChanging = false;
/** Several quick taps become one or two requests: while one is on its way, only the last choice waits. */
export async function setPlaces(wanted: number) {
  places.set({ wanted });
  if (isChanging) return;
  isChanging = true;
  for (let sent = wanted; ;) {
    const answer = await ask<Info>({ method: "PATCH", path: "/settings", body: { threads: sent } }, isInfo);
    const newest = places.get().wanted ?? sent;
    if (newest !== sent) {
      sent = newest;
      continue;
    }
    if (answer.isDone) takeInfo(answer.said);
    places.set(answer.isDone ? {} : { wanted: sent, why: answer.why });
    break;
  }
  isChanging = false;
}

const isCleaned = shape<Cleaned>({
  threads: listOf(shape({ name: isText, result: oneOf(["cleaned", "skipped", "not_finished"]), why: maybe(isText) })),
  freedBytes: isNumber,
});

type Cleaning = { is: "idle" } | { is: "busy" } | { is: "done"; said: Cleaned } | { is: "failed"; why: Failure };
const cleaning = shared<Cleaning>({ is: "idle" });
export const useCleaning = cleaning.use;

/** Removes the working copies of merged threads. */
export async function clean() {
  if (cleaning.get().is === "busy") return;
  cleaning.set({ is: "busy" });
  const answer = await ask({ method: "POST", path: "/clean", body: {} }, isCleaned);
  cleaning.set(answer.isDone ? { is: "done", said: answer.said } : { is: "failed", why: answer.why });
}

/** The user has seen how it went. */
export const forgetCleaning = () => {
  if (cleaning.get().is !== "busy") cleaning.set({ is: "idle" });
};
