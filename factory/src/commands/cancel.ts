// `lazyass cancel`.
import { cancel as cancelFeature, type Cancelled } from "../actions/cancel.ts";

function text(r: Cancelled): string {
  if (r.kind === "already_cancelled") return "already cancelled.";
  if (r.kind === "cleaned_up") return "is done and cleaned up: nothing to cancel.";
  const done = `cancelled. The work is kept on branch ${r.branch}.`;
  if (!r.pullRequest) return done;
  const { url, notClosed } = r.pullRequest;
  return `${done}\n${notClosed === undefined ? `Closed ${url}.` : `Could not close ${url}: ${notClosed}`}`;
}

export async function cancel(args: string[]) {
  const [name = ""] = args;
  console.log(`[${name}] ${text(await cancelFeature({ name }))}`);
}
