// `lazyass update`.
import { type Updated, updateFeature as updateAction } from "../actions/update.ts";
import { queuedText } from "./shared.ts";

function text(r: Updated): string {
  switch (r.kind) {
    case "updating":
      return `updating from ${r.source}.`;
    case "queued":
      return `queued: ${queuedText()}`;
    case "refused":
      return r.why;
  }
}

export async function updateFeature(args: string[]) {
  const [name = ""] = args;
  console.log(`[${name}] ${text(await updateAction({ name }))}`);
}
