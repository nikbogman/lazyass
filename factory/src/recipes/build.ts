// The step every recipe shares: a Builder, then the checks.
import type { Level } from "../agents/adapter.ts";
import { builderPermissions, describe, read, runAgent, tail } from "../agents/agents.ts";
import { blocks, checksPart, mapNote, offLimitsPart, specPart } from "../agents/prompt.ts";
import { commitAll, discardNoise, forbidden, hasChanges } from "../git.ts";
import { exec } from "../process.ts";
import { block, stuck } from "../run/end.ts";
import { between } from "../run/steer.ts";
import { log, save, type State, step, update, worktreeDir } from "../state.ts";

const CHECK_TIMEOUT = 15 * 60_000;

/** Returns what failed, or nothing. */
export async function commands(s: State, list: string[]): Promise<string | undefined> {
  for (const command of list) {
    const r = await exec(command, { cwd: worktreeDir(s.name), timeoutMs: CHECK_TIMEOUT });
    log(s.name, { command, code: r.code });
    if (r.code !== 0) return `\`${command}\` exited with ${r.code}:\n${tail(`${r.out}\n${r.err}`.trim())}`;
  }
}

/** One fresh Builder, its work committed. */
export async function runBuilder(s: State, o: { job?: string; level?: Level; retry?: string; mustChange?: boolean }) {
  const prompt = blocks(
    specPart(s),
    o.job,
    `## Progress so far\n${read(s, "progress.md") || "Nothing yet."}`,
    checksPart(s, " (the only ones you may run besides git)"),
    offLimitsPart(s),
    mapNote(s),
    o.retry,
  );
  const level = s.attempts ? "strong" : o.level;
  const r = await runAgent(s, "builder", { level, prompt, permissions: builderPermissions(s) });
  const bad = await forbidden(s);
  if (bad.size) block(s, `The Builder touched forbidden files: ${describe(bad)}. Nothing was pushed.`);
  await commitAll(s, r.ok ? "Builder's leftover changes" : "Unfinished work of a failed Builder");
  if (!r.ok) await stuck(s, `The Builder failed: ${tail(r.text, 1000)}`);
  if (o.mustChange && !(await hasChanges(s))) block(s, `The Builder changed nothing. It said: ${tail(r.text, 1000)}`);
}

/**
 * Fresh Builders on one job until the checks pass.
 * The caller saves, together with what it moves on to.
 */
export async function buildUntilGreen(
  s: State,
  o: { attempts: number; job?: string; level?: Level; mustChange?: boolean },
) {
  while (s.attempts < o.attempts) {
    if (!s.attempts) await between(s); // a task's retries belong to the task
    update(s, { phase: "build", green: false });
    const retry = s.lastFailure && `## The last attempt failed these checks\n${s.lastFailure}`;
    await runBuilder(s, { ...o, retry });
    update(s, { phase: "check" });
    const failure = await commands(s, s.config.check);
    await discardNoise(s);
    s.attempts++;
    s.lastFailure = failure;
    if (!failure) {
      s.attempts = 0;
      s.green = true;
      return;
    }
    save(s);
  }
  s.phase = "check"; // for step(): a resumed job may have no attempt left
  const where = s.recipe === "feature" ? ` (${step(s).replace(/, attempt \d+$/, "")})` : "";
  await stuck(s, `Checks still fail after ${o.attempts} attempts${where}.\n${s.lastFailure}`);
}
