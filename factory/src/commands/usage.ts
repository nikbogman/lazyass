// The "Used:" line of `lazyass status <name>`.
import { existsSync, readFileSync } from "node:fs";

import { logPath } from "../state.ts";

const amount = (v: unknown) => (typeof v === "number" && v >= 0 ? v : undefined);
const dollars = (n: number) => `$${n.toFixed(2)}`;

function duration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** An agent run in the log, or nothing for any other line and for one that is damaged. */
function agentRun(line: string): { agent: string; ms: number; cost?: number } | undefined {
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

export function usage(name: string): string | undefined {
  if (!existsSync(logPath(name))) return;
  const runs = readFileSync(logPath(name), "utf8")
    .split("\n")
    .flatMap((line) => agentRun(line) ?? []);
  if (!runs.length) return;
  const costs = new Map<string, number>();
  for (const { agent, cost } of runs) if (cost !== undefined) costs.set(agent, (costs.get(agent) ?? 0) + cost);
  const total = [...costs.values()].reduce((a, b) => a + b, 0);
  const each = [...costs].map(([agent, cost]) => `${agent} ${dollars(cost)}`).join(", ");
  const time = duration(runs.reduce((sum, r) => sum + r.ms, 0));
  return (
    `Used: ${runs.length} agent run${runs.length > 1 ? "s" : ""}, ${time}` +
    (costs.size ? `, ${dollars(total)} at API prices (${each})` : "")
  );
}
