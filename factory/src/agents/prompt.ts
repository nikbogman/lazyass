// The parts of a prompt that more than one agent is shown.
import { mapIn } from "../app-checks/map.ts";
import { offLimits } from "../patterns.ts";
import type { Finding, State } from "../state.ts";

/** Joins the parts that apply. */
export const blocks = (...parts: (string | false | 0 | undefined)[]) => parts.filter(Boolean).join("\n\n");

export const requestPart = (s: State) => `## Request (the user's exact words)\n${s.request}`;

export const contextPart = (s: State) => s.context && `## Context from the chat (not the user's words)\n${s.context}`;

/** For the Dispatcher, which may have to write its spec again. */
export const titlePart = (s: State) => s.title && `## The title so far\n${s.title}`;

/** For every agent that is shown the request. */
export function said(s: State) {
  // Neither a change that is not applied yet nor an open question is part of what is built now.
  const all = s.messages ?? [];
  const from = s.change?.from ?? s.openFrom;
  const until = from === undefined ? all.length : all.findIndex((m) => m.id === from);
  const messages = all.slice(0, until);
  return messages.length
    ? `## The user's later messages (their exact words, oldest first; where they differ from the request, the later one wins)\n${messages.map((m, i) => `### Message ${i + 1}\n${m.words}`).join("\n\n")}`
    : undefined;
}

export const specPart = (s: State) => `## Spec\n${s.spec}`;

/** What is asked. Those that judge the work don't see the context, which isn't the user's words. */
export const asked = (s: State, isJudge = false) =>
  blocks(requestPart(s), !isJudge && contextPart(s), said(s), specPart(s));

export const checksPart = (s: State, note = "") => `## Check commands${note}\n${s.config.check.join("\n")}`;

/** For the Builder only. */
export const quickCheckPart = (s: State) =>
  s.config.quickCheck &&
  `## Quick check\n${s.config.quickCheck}\n\n` +
    "While you work, run it with the paths of only the files you work on added at the end, relative to the current folder and with `/`. It is the one command that takes arguments of your own.\n" +
    "Run the check commands above at most once, before you finish. lazyass runs them again after you.\n" +
    "If it is refused for a file, leave that file out.";

export const offLimitsPart = (s: State, paths = offLimits(s)) => `## Off limits\n${paths.join("\n")}`;

/** Asked of the Planner and the Explorer, only for a project that can be checked. */
export const visibleAsk = (s: State, where: string) =>
  s.config.verify &&
  `## Can the change be seen in the app?\nThe running app of this project can be checked in a browser. Add one more section, ${where}:\n\n## Visible\nyes: <what to look at, and where>\n\nor, when nothing a user can see changes:\n\n## Visible\nno: <why>\n\nIt is one line, and it may appear in the pull request: don't quote the user.`;

/** For Builders and the Reviewer of a project with a map. */
export const mapNote = (s: State, forReviewer = false) =>
  s.config.verify &&
  `## Feature map\n\`${mapIn(s)}/\` describes the app's screens, one file per feature. ` +
    (forReviewer
      ? "A change to a screen needs its map file updated to match. A missing or wrong update is blocking."
      : "If you change a screen, update its map file in the same work. Never describe broken behaviour as if it were meant.");

export const listFindings = (findings: Finding[]) =>
  findings.map((f) => `### ${f.id}: ${f.title}\n${f.body}`).join("\n\n");

export const listFiles = (files: string[]) => files.map((f) => `\`${f}\``).join(", ");
