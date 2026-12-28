// How a run stops before its last step: paused, stuck, or sent back to the top.
import { existsSync, rmSync } from "node:fs";

import { hasChanges } from "./git.ts";
import { mailLock, pauseFile } from "./mail.ts";
import { save, type State } from "./state.ts";

/** The run ends here: paused, waiting or blocked. The state is saved. */
export class Halt extends Error {}
/** Take the recipe from the top: the direction changed, or only the handover is left. */
export class Redirect extends Error {}

export async function steered(steps: () => Promise<unknown>) {
  for (;;) {
    try {
      return await steps();
    } catch (e) {
      if (e instanceof Halt) return;
      if (!(e instanceof Redirect)) throw e;
    }
  }
}

/** Ends the feature: stuck with nothing pushed. */
export function block(s: State, reason: string): never {
  Object.assign(s, { status: "stuck", phase: "blocked", reason });
  save(s);
  throw new Halt();
}

/** Ends the feature: stuck, with any work kept as a draft pull request. */
export async function stuck(s: State, reason: string): Promise<never> {
  if (!(await hasChanges(s))) block(s, reason);
  s.blocked = reason;
  s.phase = "handover";
  save(s);
  throw new Redirect();
}

export function pauseIfAsked(s: State) {
  const mail = mailLock(s.name);
  try {
    if (!existsSync(pauseFile(s.name))) return;
    Object.assign(s, { status: "paused", limitUntil: undefined });
    save(s);
    rmSync(pauseFile(s.name), { force: true });
  } finally {
    mail.close();
  }
  throw new Halt();
}

/** Sleeps in short steps, by the clock: a pause works at once and a laptop that slept carries on. */
export async function waitForLimit(s: State, until: number) {
  s.limitUntil = until;
  save(s);
  while (Date.now() < until) {
    pauseIfAsked(s);
    await Bun.sleep(200);
  }
  s.limitUntil = undefined;
  save(s);
}
