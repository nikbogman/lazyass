// Reading how features stand. This changes nothing and starts nothing: a caller that can be the parent of a run
// calls `revive` first.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { type LiveLine, readLive } from "../live.ts";
import { featureDir, home } from "../paths.ts";
import { messageText, pending } from "../run/mail.ts";
import { load, type State } from "../state.ts";
import { type Overlap, overlaps } from "./overlap.ts";
import { existing } from "./shared.ts";
import { type AgentRun, agentRuns } from "./usage.ts";

export type Listed =
  /** `name`: its folder. Only a folder that was copied or renamed by hand has a state with another name. */
  | { kind: "feature"; name: string; state: State; overlaps: Overlap[] }
  /** Its state file can't be read. */
  | { kind: "damaged"; name: string; file: string };

export type Details = {
  state: State;
  overlaps: Overlap[];
  /** The messages not handled yet, oldest first. */
  pending: { id: string; words: string }[];
  runs: AgentRun[];
  /** What it does now, if that is known. */
  live?: LiveLine;
};

/** Every feature, by name. A folder without a state is a start that has not finished. */
function features(): ({ kind: "feature"; name: string; state: State } | Extract<Listed, { kind: "damaged" }>)[] {
  const dir = join(home(), "features");
  return (existsSync(dir) ? readdirSync(dir).sort() : []).flatMap((name) => {
    try {
      const state = load(name);
      return state ? { kind: "feature" as const, name, state } : [];
    } catch {
      return { kind: "damaged" as const, name, file: join(featureDir(name), "state.json") };
    }
  });
}

const statesOf = (all: ReturnType<typeof features>) => all.flatMap((f) => (f.kind === "feature" ? f.state : []));

/** What the other files of a feature add to its state. */
export const detailsOf = (state: State, others: Overlap[]): Details => ({
  state,
  overlaps: others,
  pending: pending(state).map((id) => ({ id, words: messageText(state.name, id) })),
  runs: agentRuns(state.name),
  live: readLive(state),
});

/** `find`: for a caller that asks again and again, and need not have git look each time. */
export async function statusOfAll(find = overlaps): Promise<Listed[]> {
  const all = features();
  const found = await find(statesOf(all));
  return all.map((f) => (f.kind === "feature" ? { ...f, overlaps: found.get(f.state.name) ?? [] } : f));
}

export async function statusOf(o: { name: string }): Promise<Details> {
  const state = existing(o.name);
  const others = statesOf(features()).filter((s) => s.name !== state.name && s.project === state.project);
  const found = await overlaps([state, ...others]);
  return detailsOf(state, found.get(state.name) ?? []);
}
