// Running agents, and asking again when what they hand back is refused.
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";

import { forbidden, listForbidden } from "../branch.ts";
import { isLevel, type Level, LEVELS } from "../config.ts";
import { liveLine } from "../live.ts";
import { worktreeDir } from "../paths.ts";
import { tail } from "../process.ts";
import { block, Redirect, stoppable, stuck, waitForLimit } from "../run/end.ts";
import { log, save, type State } from "../state.ts";
import { step } from "../step.ts";
import { adapter, type Mcp, type Permissions, type Response } from "./adapter.ts";
import { markdown, read, stateFile } from "./files.ts";
import { filePermissions } from "./permissions.ts";
import { blocks } from "./prompt.ts";
import type { Agent, Name } from "./roles.ts";

type Job = {
  prompt: string;
  cwd: string;
  permissions: Permissions;
  /** What this job needs, instead of the level in the agent's file. */
  level?: Level;
  /** The chosen level. The agent runs at this or what the job needs, whichever is higher. */
  min?: Level;
  /** The section of the agent's file this job is shown, such as "Checklist: spec". */
  part?: string;
  mcp?: Mcp;
  signal?: AbortSignal;
};

/** Runs an agent, and writes each call down. A usage limit is no failed attempt: wait, then the same call again. */
export async function callAgent(
  agent: Name | "mapper",
  { level, min, part, ...job }: Job,
  record: (call: object) => void,
  wait: (until: number) => Promise<void>,
  watch?: () => ReturnType<typeof liveLine>,
): Promise<Response> {
  const { meta, body } = markdown(`agents/${agent}.md`);
  if (!isLevel(meta.level) || !meta.effort) throw new Error(`agents/${agent}.md needs a level and an effort.`);
  // A file may end with sections for single jobs, such as the Reviewer's checklists. Only the one for this job is shown.
  const [own, ...parts] = body.split(/^(?=## (?:Checklist|Job): )/m);
  const needed = level ?? meta.level;
  const request = {
    ...job,
    agent,
    instructions: own + (part ? parts.find((p) => p.startsWith(`## ${part}\n`))! : ""),
    level: min && LEVELS.indexOf(min) > LEVELS.indexOf(needed) ? min : needed,
    effort: meta.effort,
  };
  const run = await adapter();
  for (;;) {
    const began = Date.now();
    const live = watch?.();
    const r = await run({ ...request, onTool: live && ((call) => live.tool(call)) }).finally(() => live?.end());
    const isStopped = !r.ok && !!job.signal?.aborted; // no failure of the agent
    record({
      agent,
      level: request.level,
      effort: request.effort,
      model: r.model,
      durationMs: Date.now() - began,
      ok: r.ok || isStopped,
      ...(isStopped && { stopped: true }),
      usage: r.usage,
      costUsd: r.costUsd,
      denials: r.denials,
      ...(r.ok || isStopped ? {} : { error: r.text }),
    });
    if (r.ok || isStopped || !r.resetsAt) return r;
    await wait(r.resetsAt);
  }
}

const titled = (agent: Name) => agent[0]!.toUpperCase() + agent.slice(1);

/** How an agent that runs next to a step differs from one that is the step: see run/reading.ts. */
export type Aside = {
  /** Where why its last file was refused is kept, instead of in the state. */
  memo: { rejected?: string };
  /** Ends it, instead of the feature being stuck. */
  stuck: (why: string) => never;
  wait: (until: number) => Promise<void>;
  watch?: () => ReturnType<typeof liveLine>;
  /** Whether forbidden files are its own, asked once it is done. */
  isChecked: () => boolean;
};

/** An agent of a feature, in its worktree. If it touched a forbidden file, the feature ends here. */
export async function runAgent(s: State, agent: Name, job: Omit<Job, "cwd" | "min">, aside?: Aside): Promise<Response> {
  const own = { ...job, cwd: worktreeDir(s.name), min: s.config.level };
  const record = (call: object) => log(s.name, { step: step(s), ...call });
  const checked = async (r: Response, isOwn: boolean) => {
    const bad = isOwn ? await forbidden(s) : undefined;
    if (bad?.size) block(s, `The ${titled(agent)} touched forbidden files: ${listForbidden(bad)}. Nothing was pushed.`);
    return r;
  };
  if (aside) {
    const r = await callAgent(agent, own, record, aside.wait, aside.watch);
    return checked(r, aside.isChecked());
  }
  return stoppable(s, async (signal) => {
    const wait = (until: number) => waitForLimit(s, until, signal);
    const r = await callAgent(agent, { ...own, signal }, record, wait, () => liveLine(s));
    if (!r.ok && signal.aborted) throw new Redirect(); // its work is dropped with the change: see steer.ts
    return checked(r, true);
  });
}

/** Runs an agent for its file, with one retry if the file is refused. */
export async function produce<T extends object>(
  s: State,
  { name, file, part, parse, deny = [], failed }: Agent<T>,
  prompt: string,
  more: Pick<Job, "part" | "mcp"> = {},
  aside?: Aside,
): Promise<T> {
  const memo = aside?.memo ?? s;
  const fail = (why: string) => (aside ? aside.stuck(why) : stuck(s, why));
  const who = titled(name);
  const permissions = filePermissions(s, file, deny);
  // A spec written just before the run was killed is kept. A Builder can't have planted it: it may not edit
  // spec.md, and `plan` deletes it before the Dispatcher has to write it again.
  let out = file === "spec.md" && existsSync(stateFile(s, file)) ? parse(read(s, file), s) : undefined;
  while (!out || "error" in out) {
    rmSync(stateFile(s, file), { recursive: true, force: true });
    mkdirSync(dirname(stateFile(s, file)), { recursive: true });
    const again = memo.rejected && `## Your last ${file} was rejected\n${memo.rejected}`;
    const r = await runAgent(s, name, { prompt: blocks(prompt, again), permissions, part, ...more }, aside);
    if (!r.ok) {
      if (!failed) return fail(`The ${who} failed: ${tail(r.text, 1000)}`);
      out = failed(`the ${who} failed`); // its words are in the log only: they may hold anything
      break;
    }
    out = parse(read(s, file), s);
    if ("error" in out) {
      if (memo.rejected && failed) {
        out = failed(`the ${who}'s report was rejected twice`);
        break;
      }
      if (memo.rejected) return fail(`The ${who}'s ${file} was rejected twice. ${out.error}`);
      memo.rejected = out.error;
      save(s);
    }
  }
  memo.rejected = undefined;
  return out;
}
