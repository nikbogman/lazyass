// What the agents of a feature used.
import { existsSync, readFileSync } from "node:fs";

import { isTable, isText } from "../guards.ts";
import { logPath } from "../state.ts";

/** One run of an agent. `step` is what the feature was doing. `cost` is in dollars at API prices, if the adapter knows it. */
export type AgentRun = { agent: string; step: string; model: string; ms: number; cost?: number; ok: boolean };

const amount = (v: unknown) => (typeof v === "number" && v >= 0 ? v : undefined);

/** An agent run in the log, or nothing for any other line and for one that is damaged. */
function agentRun(line: string): AgentRun | undefined {
  try {
    const entry: unknown = JSON.parse(line);
    if (!isTable(entry) || !isText(entry.agent)) return;
    return {
      agent: entry.agent,
      step: isText(entry.step) ? entry.step : "",
      model: isText(entry.model) ? entry.model : "",
      ms: amount(entry.durationMs) ?? 0,
      cost: amount(entry.costUsd),
      ok: entry.ok !== false,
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
