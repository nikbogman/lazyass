// `lazyass clean`.
import { parseArgs } from "node:util";

import { clean as cleanFeatures, type Cleaned } from "../actions/clean.ts";

function text(r: Cleaned): string {
  switch (r.kind) {
    case "cleaned":
      return `cleaned: the pull request is merged.${r.keptBranch ? ` Branch ${r.keptBranch} could not be deleted.` : ""}`;
    case "skipped":
      return `skipped: ${r.why}`;
    case "not_finished":
      return `not finished: ${r.why}. Close what uses ${r.worktree}, then: lazyass clean`;
  }
}

export async function clean(args: string[]) {
  parseArgs({ args, options: {} }); // refuses a name: this goes over all features
  const { outcomes, freed } = await cleanFeatures();
  for (const r of outcomes) console.log(`[${r.name}] ${text(r)}`);
  if (outcomes.some((r) => r.kind === "cleaned"))
    console.log(`Freed ${freed < 1e6 ? "less than 1" : Math.round(freed / 1e6)} MB.`);
  else if (!outcomes.length) console.log("Nothing to clean.");
}
