// What the agents of a feature used.
import { existsSync, readFileSync } from "node:fs";

import { logPath } from "../state.ts";

/** One run of an agent. `cost` is in dollars at API prices, if the adapter knows it. */
export type AgentRun = { agent: string; ms: number; cost?: number };

const amount = (v: unknown) => (typeof v === "number" && v >= 0 ? v : undefined);

/** An agent run in the log, or nothing for any other line and for one that is damaged. */
function agentRun(line: string): AgentRun | undefined {
  try {
    const entry: unknown = JSON.parse(line);
    if (!entry || typeof entry !== "object" || !("agent" in entry) || typeof entry.agent !== "string") return;
    return {
      agent: entry.agent,
      ms: ("durationMs" in entry && amount(entry.durationMs)) || 0,
      cost: "costUsd" in entry ? amount(entry.costUsd) : undefined,
    };
  } catch {
    // half-written: the run was killed
  }
}

export function agentRuns(name: string): AgentRun[] {
  if (!existsSync(logPath(name))) return [];
  return readFileSync(logPath(name), "utf8")
    .split("\n")
    .flatMap((line) => agentRun(line) ?? []);
}
