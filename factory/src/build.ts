// The step every recipe shares: a Builder, then the checks.
import type { Level } from "./adapter.ts";
import { builderPermissions, describe, offLimits, read, runAgent, tail } from "./agents.ts";
import { commitAll, discardNoise, forbidden, hasChanges } from "./git.ts";
import { block, stuck } from "./handover.ts";
import { exec, log, save, type State, step, worktreeDir } from "./state.ts";
import { between } from "./steer.ts";
import { mapNote } from "./verify.ts";

const CHECK_TIMEOUT = 15 * 60_000;

/** Returns what failed, or nothing. */
export async function commands(s: State, list: string[]): Promise<string | undefined> {
  for (const command of list) {
    const r = await exec(command, { cwd: worktreeDir(s.name), timeoutMs: CHECK_TIMEOUT });
    log(s.name, { command, code: r.code });
    if (r.code !== 0) return `\`${command}\` exited with ${r.code}:\n${tail(`${r.out}\n${r.err}`.trim())}`;
  }
}

/** One fresh Builder, its work committed. False: the feature has ended. */
export async function runBuilder(
  s: State,
  o: { job?: string; level?: Level; retry?: string; mustChange?: boolean },
): Promise<boolean> {
  const prompt = [
    `## Spec\n${s.spec}`,
    o.job,
    `## Progress so far\n${read(s, "progress.md") || "Nothing yet."}`,
    `## Check commands (the only ones you may run besides git)\n${s.config.check.join("\n")}`,
    `## Off limits\n${offLimits(s).join("\n")}`,
    mapNote(s),
    o.retry,
  ]
    .filter(Boolean)
    .join("\n\n");
  const r = await runAgent(s, "builder", s.attempts ? "strong" : o.level, prompt, builderPermissions(s));
  const bad = await forbidden(s);
  if (bad.size) return block(s, `The Builder touched forbidden files: ${describe(bad)}. Nothing was pushed.`);
  await commitAll(s, r.ok ? "Builder's leftover changes" : "Unfinished work of a failed Builder");
  if (!r.ok) {
    await stuck(s, `The Builder failed: ${tail(r.text, 1000)}`);
    return false;
  }
  if (o.mustChange && !(await hasChanges(s)))
    return block(s, `The Builder changed nothing. It said: ${tail(r.text, 1000)}`);
  return true;
}

/**
 * Fresh Builders on one job until the checks pass. False: the feature has ended.
 * On success the caller saves, together with what it moves on to.
 */
export async function buildUntilGreen(
  s: State,
  o: { attempts: number; job?: string; level?: Level; mustChange?: boolean },
): Promise<boolean> {
  while (s.attempts < o.attempts) {
    if (!s.attempts) await between(s); // a task's retries belong to the task
    s.phase = "build";
    s.green = false;
    save(s);
    const retry = s.lastFailure && `## The last attempt failed these checks\n${s.lastFailure}`;
    if (!(await runBuilder(s, { ...o, retry }))) return false;
    s.phase = "check";
    save(s);
    const failure = await commands(s, s.config.check);
    await discardNoise(s);
    s.attempts++;
    s.lastFailure = failure;
    if (!failure) {
      s.attempts = 0;
      s.green = true;
      return true;
    }
    save(s);
  }
  s.phase = "check"; // for step(): a resumed job may have no attempt left
  const where = s.recipe === "feature" ? ` (${step(s).replace(/, attempt \d+$/, "")})` : "";
  await stuck(s, `Checks still fail after ${o.attempts} attempts${where}.\n${s.lastFailure}`);
  return false;
}
