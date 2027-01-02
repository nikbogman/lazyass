// Bringing a finished feature with an open pull request up to date with main, or one with `--from` with its base.
import { messageOf } from "../errors.ts";
import { lock } from "../lock.ts";
import { type Base, baseFor } from "../run/base.ts";
import { undoUpdate } from "../run/end.ts";
import { places, takePlace } from "../run/queue.ts";
import { reasonsToUpdate } from "../run/update.ts";
import { baseName, type State, update } from "../state.ts";
import { notFinished, updatable } from "./allowed.ts";
import { ActionError, existing, launch, refuse, revive, textOf } from "./shared.ts";
import { behindGitHub, notCheckedOut, notCommitted, notOpen, plain, type Why } from "./untouched.ts";

/** `source`: the branch it is updated from. */
export type Updated =
  | { kind: "updating" | "queued"; source: string }
  /** There is nothing to update, or it can't be done without losing something. `why` goes on after the name. */
  | ({ kind: "refused" } & Why);

/** Why there is nothing to update, or it can't be done without losing something. Else what it is updated from. */
async function refusal(s: State): Promise<Why | { source: string }> {
  const found = updatable(s);
  if ("why" in found) return plain(found.why);
  // The merge resets what is checked out.
  const early = (await notOpen(s, found.prUrl)) ?? (await notCheckedOut(s));
  if (early) return early;
  if (s.status === "stuck" && s.updating) {
    const { reason } = s;
    await undoUpdate(s, { status: "stuck", reason, blocked: reason, updateFailed: true, phase: "handover" });
  }
  const dirty = await notCommitted(s);
  if (dirty) return dirty;

  let main: Base;
  try {
    main = await baseFor(s);
  } catch (e) {
    const text = textOf(e, "origin could not be fetched. Check your connection and the address of origin.");
    if (!s.from) return refuse("failed", text)(e);
    return { why: messageOf(e), text };
  }
  const source = baseName({ from: s.from, base: main.base });
  const behind = await behindGitHub(s);
  if (behind) return behind;
  // With another base the pull request has to follow, even if nothing has to be merged.
  if (s.from && (main.base !== s.base || main.must)) return { source };
  const reasons = await reasonsToUpdate(s, main.baseSha, main.base);
  if (!reasons) return plain(`${source} has not moved.`);
  if (!reasons.length)
    return { why: "nothing in it matters to this feature.", text: `nothing new on ${source} matters to it.` };
  return { source };
}

export async function updateFeature(o: { name: string }): Promise<Updated> {
  const { name } = existing(o.name);
  revive();
  // Looked at first without the lock: a run holds it.
  const early = notFinished(existing(name));
  if (early) return { kind: "refused", ...plain(early) };
  const held = lock(name, 3000);
  if (!held) throw new ActionError("failed", `[${name}] is busy with another lazyass command. Try again in a moment.`);
  let got: "running" | "queued";
  let source: string;
  try {
    const s = existing(name);
    const found = await refusal(s);
    if ("why" in found) return { kind: "refused", ...found };
    source = found.source;
    places(); // a wrong config.toml is refused before anything is changed
    update(s, { onlyUpdate: true, finished: true, phase: "update" });
    got = takePlace(s);
  } finally {
    held.close();
  }
  launch(name);
  return { kind: got === "running" ? "updating" : "queued", source };
}
