// What GitHub said last about a thread's pull request. It is saved beside the state, which belongs to the run.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { type Check, isNumber, isText, maybe, oneOf, shape } from "../guards.ts";
import { mergedAt, pullRequest } from "../run/pull-request.ts";
import { featureDir, load, replaceFile, type State } from "../state.ts";

const STATES = ["open", "merged", "closed"] as const;
const isPullRequestState = oneOf(STATES);

/** `url`: the pull request it is about. A feature can get another one. */
type Answer = { url: string; state: (typeof STATES)[number]; mergedAt?: number };
const isAnswer: Check<Answer> = shape<Answer>({ url: isText, state: isPullRequestState, mergedAt: maybe(isNumber) });

const answerFile = (name: string) => join(featureDir(name), "pull-request.json");

function lastAnswer(s: State): Answer | undefined {
  try {
    const saved: unknown = JSON.parse(readFileSync(answerFile(s.name), "utf8"));
    return isAnswer(saved) && saved.url === s.prUrl ? saved : undefined;
  } catch {
    return undefined; // never asked, or damaged: then it is asked again
  }
}

/** What the thread view shows of it. A cancel closes the pull request, so an older "open" says nothing. */
export function pullRequestOf(s: State): { pullRequest?: Answer["state"]; mergedAt?: number } {
  const last = lastAnswer(s);
  if (!last || (s.status === "cancelled" && last.state === "open")) return {};
  return { pullRequest: last.state, mergedAt: last.mergedAt };
}

/** Asks GitHub and saves the answer. Without one it throws, and the last answer stays. */
export async function askGitHub(name: string) {
  const s = load(name);
  if (!s?.prUrl) return;
  const pr = await pullRequest(s.project, s.prUrl);
  const state = pr.state.toLowerCase();
  if (!isPullRequestState(state)) throw new Error(`GitHub gave an unknown state: ${pr.state}`);
  const last = lastAnswer(s);
  if (last?.state === state || last?.state === "merged") return;
  const answer: Answer = {
    url: s.prUrl,
    state,
    mergedAt: state === "merged" ? await mergedAt(s.project, s.prUrl) : undefined,
  };
  const made = `${answerFile(name)}.${process.pid}.tmp`; // another server may save its own
  writeFileSync(made, JSON.stringify(answer));
  replaceFile(made, answerFile(name));
}
