// What a feature is doing, in words.
import { baseName, type State } from "./state.ts";

/** What a running feature is doing. */
export function step(s: State): string {
  // The phases of building and reviewing are used as usual while main is merged in.
  if (s.updating || s.phase === "update") {
    const inApp = s.phase === "app" || s.phase === "verify";
    const what = s.phase === "review" ? ", review" : inApp ? ", checking in the app" : "";
    return `updating from ${baseName(s)}${what}` + (s.attempts ? `, attempt ${s.attempts + 1}` : "");
  }
  if (s.phase === "plan") return "planning";
  if (s.phase === "review") return `review, round ${s.reviews.length + 1}`;
  if (s.phase === "cause") return "finding the cause";
  if (s.phase === "app") return "starting the app";
  if (s.phase === "verify") return "checking in the app";
  // A cleanup paused after the list was made is still in the phase of the step before.
  const listed = s.recipe === "cleanup" && s.phase === "removals";
  if (s.phase === "removals" && !s.removals) return "listing what to remove";
  if (s.phase !== "build" && s.phase !== "check" && !listed) return s.phase;
  if (s.recipe === "cleanup") {
    if (!s.removals) return s.checkedBase ? "listing what to remove" : "checking the untouched code";
    const job = s.reviews.length
      ? `fixing, round ${s.reviews.length}`
      : s.addedTests || s.removals.noTests
        ? "removing"
        : "writing missing tests";
    return job + (s.attempts ? `, attempt ${s.attempts + 1}` : "");
  }
  if (s.recipe === "bugfix") {
    const fix = s.reviews.length
      ? `fixing, round ${s.reviews.length}`
      : s.test || s.cause?.noTest
        ? "fixing"
        : "writing a failing test";
    return fix + (s.attempts ? `, attempt ${s.attempts + 1}` : "");
  }
  if (!s.plan) return `${s.phase}, attempt ${s.attempts + 1}`;
  const tasks = s.plan.tasks.length;
  const job = s.task < tasks ? `task ${s.task + 1}/${tasks}` : `fixing, round ${s.reviews.length}`;
  return job + (s.attempts ? `, attempt ${s.attempts + 1}` : "");
}
