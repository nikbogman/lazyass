// The step every recipe shares: a Builder, then the checks.
import { runAgent } from "../agents/agents.ts";
import { markdown, read } from "../agents/files.ts";
import { builderPermissions } from "../agents/permissions.ts";
import { blocks, checksPart, mapNote, offLimitsPart, quickCheckPart, specPart } from "../agents/prompt.ts";
import { commitAll, discardNoise, hasNewWork, headOf } from "../branch.ts";
import type { Level } from "../config.ts";
import { liveLine } from "../live.ts";
import { worktreeDir } from "../paths.ts";
import { exec, tail } from "../process.ts";
import { block, leaveIfStopped, Redirect, stoppable, stuck } from "../run/end.ts";
import { between, readMail } from "../run/steer.ts";
import { log, type Recipe, save, type State, update } from "../state.ts";
import { step } from "../step.ts";
import { dropReport, moveUp, rejectedReport } from "./move-up.ts";

/** How often a recipe tries: Builders for one job, and rounds of review. */
export function limitsOf(recipe: Recipe) {
  const { attempts, rounds } = markdown(`recipes/${recipe}.md`).meta;
  return { attempts: Number(attempts), rounds: Number(rounds) };
}

const CHECK_TIMEOUT = 15 * 60_000;

/** Returns what failed, or nothing. */
export async function commands(s: State, list: string[]): Promise<string | undefined> {
  for (const command of list) {
    const live = liveLine(s);
    live.tool({ kind: "run", command });
    const run = stoppable(s, async (signal) => {
      const done = await exec(command, { cwd: worktreeDir(s.name), timeoutMs: CHECK_TIMEOUT, signal });
      if (done.code !== 0 && signal.aborted) throw new Redirect();
      return done;
    });
    const r = await run.finally(() => live.end());
    log(s.name, { command, code: r.code });
    if (r.code !== 0) return `\`${command}\` exited with ${r.code}:\n${tail(`${r.out}\n${r.err}`.trim())}`;
  }
}

/**
 * Runs the project's checks and drops what they left behind. Returns what failed, or nothing.
 * `isDone` says whether that ends the task: from then on nothing stops it.
 */
export async function runChecks(s: State, isDone?: (failure?: string) => boolean): Promise<string | undefined> {
  update(s, { phase: "check" }); // a run killed here drops what the checks left behind
  const failure = await commands(s, s.config.check);
  if (isDone) s.green = isDone(failure);
  await discardNoise(s);
  return failure;
}

/** The checks must pass before any change. `otherwise` says what couldn't be shown if they don't. */
export async function checkUntouched(s: State, otherwise: string) {
  if (s.checkedBase) return;
  const failure = await runChecks(s);
  if (failure) block(s, `The checks already fail on the untouched code, ${otherwise}.\n${failure}`);
  s.checkedBase = true;
}

const ONLY_CHECKS = " (the only ones you may run besides git)";
const AND_QUICK_CHECK = " (besides git and the quick check below, the only ones you may run)";

type Building = { job?: string; level?: Level; mustChange?: boolean; mayMoveUp?: boolean };

/** One fresh Builder, its work committed. */
export async function runBuilder(s: State, o: Building & { retry?: string }): Promise<void> {
  if (o.mayMoveUp) dropReport(s);
  // Whoever loops over it clears this when its job is done. A change that stops the job goes back to here.
  s.begun ||= { from: await headOf(s), progress: read(s, "progress.md") };
  save(s);
  const prompt = blocks(
    specPart(s),
    o.job,
    `## Progress so far\n${read(s, "progress.md") || "Nothing yet."}`,
    checksPart(s, s.config.quickCheck ? AND_QUICK_CHECK : ONLY_CHECKS),
    quickCheckPart(s),
    offLimitsPart(s),
    mapNote(s),
    o.retry,
    o.mayMoveUp && rejectedReport(s),
  );
  const level = s.attempts ? "strong" : o.level;
  const part = o.mayMoveUp ? "Job: quick" : undefined;
  const r = await runAgent(s, "builder", { level, prompt, part, permissions: builderPermissions(s) });
  await commitAll(s, r.ok ? "Builder's leftover changes" : "Unfinished work of a failed Builder");
  leaveIfStopped(s);
  if (!r.ok) await stuck(s, `The Builder failed: ${tail(r.text, 1000)}`);
  // Before the checks: a Builder that reports may leave them failing, or have changed nothing.
  if (o.mayMoveUp && (await moveUp(s))) return runBuilder(s, o);
  if (o.mustChange && !(await hasNewWork(s))) block(s, `The Builder changed nothing. It said: ${tail(r.text, 1000)}`);
}

/**
 * Fresh Builders on one job until the checks pass.
 * `beforeChecks` returns what failed, or nothing: a failed attempt, without running the checks.
 * The caller saves, together with what it moves on to.
 */
export async function buildUntilGreen(
  s: State,
  o: Building & { attempts: number; beforeChecks?: () => Promise<string | undefined> },
) {
  while (s.attempts < o.attempts) {
    // A task's retries belong to the task, so a pause waits for them. A message doesn't.
    await (s.attempts ? readMail(s) : between(s));
    update(s, { phase: "build", green: false });
    const retry = s.lastFailure && `## The last attempt failed these checks\n${s.lastFailure}`;
    await runBuilder(s, { ...o, retry });
    const failure = (await o.beforeChecks?.()) ?? (await runChecks(s, (failed) => !failed));
    leaveIfStopped(s);
    s.attempts++;
    s.lastFailure = failure;
    if (!failure) {
      s.attempts = 0;
      s.begun = undefined;
      s.green = true;
      return;
    }
    save(s);
  }
  s.phase = "check"; // for step(): a resumed job may have no attempt left
  const where = s.recipe === "feature" ? ` (${step(s).replace(/, attempt \d+$/, "")})` : "";
  await stuck(s, `Checks still fail after ${o.attempts} attempts${where}.\n${s.lastFailure}`);
}
