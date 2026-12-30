// Each agent that hands back a file: which one, and what is accepted of it.
import { hasScreenshots } from "../paths.ts";
import type { State } from "../state.ts";
import {
  checkSpec,
  type Invalid,
  parseCause,
  parseFindings,
  parseRemovals,
  parseReply,
  parseRevisedPlan,
  parseVerified,
} from "./parse.ts";

export type Name = "dispatcher" | "planner" | "explorer" | "builder" | "reviewer" | "verifier";

/** An agent that reads the project and hands back one file in `.lazyass/`. */
export type Agent<T extends object> = {
  name: Exclude<Name, "builder">;
  file: string;
  /** The section of the agent's file for this job, such as "Job: cause". */
  part?: string;
  parse: (text: string, s: State) => Invalid | T;
  /** Denied on top of what no agent may do. */
  deny?: string[];
  /** What to go on with, instead of being stuck, when the agent fails or its file is refused twice. */
  failed?: (why: string) => T;
};

/** The recipe a spec must use, if that is settled. A spec the Planner sent back stays a feature. */
export const chosenRecipe = (s: State) => (s.specProblem ? "feature" : s.forced);
/**
 * The same for a changed spec. Once a bug's cause is known, or a cleanup's list is made, there may be commits, which
 * only a plan can take in a new direction.
 */
export const changedRecipe = (s: State) => (s.recipe === "feature" || s.cause || s.removals ? "feature" : s.forced);

// Those that judge the work don't see what the Builders said about it.
const NO_PROGRESS = ["Read(./.lazyass/progress.md)"];

export const AGENTS = {
  dispatcher: { name: "dispatcher", file: "spec.md", parse: (text, s) => checkSpec(text, s.request, chosenRecipe(s)) },
  /** The Dispatcher again, for a message from the user. */
  dispatcherReply: {
    name: "dispatcher",
    file: "reply.md",
    parse: (text, s) => parseReply(text, s.request, changedRecipe(s)),
  },
  planner: { name: "planner", file: "plan.md", parse: (text, s) => parseRevisedPlan(s, text) },
  explorer: {
    name: "explorer",
    file: "cause.md",
    part: "Job: cause",
    parse: (text, s) => parseCause(text, !!s.config.verify),
  },
  /** The Explorer again, for a cleanup. */
  explorerCleanup: {
    name: "explorer",
    file: "removals.md",
    part: "Job: cleanup",
    parse: (text) => parseRemovals(text),
  },
  reviewer: { name: "reviewer", file: "findings.md", parse: (text) => parseFindings(text), deny: NO_PROGRESS },
  verifier: {
    name: "verifier",
    file: "verified.md",
    parse: (text, s) => {
      const out = parseVerified(text);
      if ("error" in out || "notChecked" in out || out.findings.length || hasScreenshots(s.name)) return out;
      return { error: "Take at least one screenshot of the result." };
    },
    deny: NO_PROGRESS,
    failed: (why) => ({ notChecked: why }), // not the change's fault
  },
} satisfies Record<string, Agent<object>>;
