// What a feature is doing, in words.
import { baseName, type State } from "./state.ts";

const WORDS: Partial<Record<State["phase"], string>> = {
  plan: "planning",
  cause: "finding the cause",
  app: "starting the app",
  verify: "checking in the app",
};

/** What a running feature is doing. */
export function step(s: State): string {
  if (s.ended) return "reading a message";
  const attempt = s.attempts ? `, attempt ${s.attempts + 1}` : "";
  // The phases of building and reviewing are used as usual while main is merged in.
  if (s.updating || s.phase === "update") {
    const inApp = s.phase === "app" || s.phase === "verify";
    const what = s.phase === "review" ? ", review" : inApp ? ", checking in the app" : "";
    return `updating from ${baseName(s)}${what}${attempt}`;
  }
  if (s.phase === "review") return `review, round ${s.reviews.length + 1}`;
  if (s.phase === "removals" && !s.removals) return "listing what to remove";
  // A cleanup paused after the list was made is still in the phase of the step before.
  const listed = s.phase === "removals" && s.recipe === "cleanup";
  if (s.phase !== "build" && s.phase !== "check" && !listed) return WORDS[s.phase] ?? s.phase;

  const fixing = `fixing, round ${s.reviews.length}`;
  if (s.recipe === "cleanup") {
    if (!s.removals) return s.checkedBase ? "listing what to remove" : "checking the untouched code";
    const hasTests = s.addedTests || s.removals.noTests;
    return (s.reviews.length ? fixing : hasTests ? "removing" : "writing missing tests") + attempt;
  }
  if (s.recipe === "bugfix") {
    const hasTest = s.test || s.cause?.noTest;
    return (s.reviews.length ? fixing : hasTest ? "fixing" : "writing a failing test") + attempt;
  }
  if (!s.plan) return `${s.phase}, attempt ${s.attempts + 1}`;
  const tasks = s.plan.tasks.length;
  return (s.task < tasks ? `task ${s.task + 1}/${tasks}` : fixing) + attempt;
}
