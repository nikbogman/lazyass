// The "Used:" line of `lazyass status <name>`.
import type { AgentRun } from "../actions/usage.ts";

const dollars = (n: number) => `$${n.toFixed(2)}`;

export function duration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function usage(runs: AgentRun[]): string | undefined {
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
