// `lazyass run`: takes a feature from where it is to its end.
import { rmSync } from "node:fs";

import { produce } from "../agents/agents.ts";
import { ignoreState, markdown, stateFile } from "../agents/files.ts";
import { blocks, contextPart, offLimitsPart, requestPart, said, titlePart } from "../agents/prompt.ts";
import { AGENTS, chosenRecipe } from "../agents/roles.ts";
import { clearIndexLock, commitAll, discardNoise } from "../branch.ts";
import { CONFIG_FILES } from "../config.ts";
import { messageOf } from "../errors.ts";
import { lock } from "../lock.ts";
import { isWhole, worktreeDir } from "../paths.ts";
import { bugfix } from "../recipes/bugfix.ts";
import { buildUntilGreen, limitsOf } from "../recipes/build.ts";
import { cleanup } from "../recipes/cleanup.ts";
import { feature, plan } from "../recipes/feature.ts";
import { FAILED_INSIDE, leftNoise, load, RECIPES, type State, update } from "../state.ts";
import { block } from "./end.ts";
import { handover } from "./handover.ts";
import { pauseFile, pending } from "./mail.ts";
import { enter, seemsFree } from "./queue.ts";
import { setUp } from "./setup.ts";
import { ask, between, finish, readPaused, steered } from "./steer.ts";
import { endFailedUpdate, updateFromMain } from "./update.ts";

/** Writes the spec and picks the recipe. */
async function dispatch(s: State) {
  update(s, { phase: "dispatch" });
  const forced = chosenRecipe(s);
  const prompt = blocks(
    `## Recipes\n${RECIPES.map((r) => markdown(`recipes/${r}.md`).body).join("\n\n")}`,
    forced && `## Chosen recipe\nUse \`${forced}\`. It was chosen for this request.`,
    s.config.level &&
      "## Chosen level\nHow strong a model the agents use is settled. If the request asks for that too, it is done: leave it out of the work.",
    requestPart(s),
    contextPart(s),
    titlePart(s),
    said(s),
    offLimitsPart(s, [...CONFIG_FILES, ...s.config.offLimits]),
    s.specProblem && `## Correct your last spec\nThe Planner read the code and says: ${s.specProblem}`,
  );
  const out = await produce(s, AGENTS.dispatcher, prompt);
  s.title = out.title ?? s.title;
  if ("stop" in out && /^question:/i.test(out.stop)) {
    rmSync(stateFile(s, "spec.md"), { force: true }); // or the next Dispatcher step would keep it
    s.askedBy = "dispatch";
    return ask(s, out.stop.replace(/^question:\s*/i, ""));
  }
  if ("stop" in out) block(s, `${out.stop}\nTo go on, say what to do instead: lazyass steer ${s.name} <words>`);
  update(s, { spec: out.spec, recipe: out.recipe, why: out.why });
}

async function quick(s: State) {
  const { attempts } = limitsOf("quick");
  // A chosen quick stays one: the user asked for less.
  await buildUntilGreen(s, { attempts, mustChange: true, mayMoveUp: s.forced !== "quick" });
}

async function recipe(s: State) {
  ignoreState(s.name);
  await clearIndexLock(worktreeDir(s.name));
  if (s.ended) {
    // A message woke it up. A change takes the recipe from the top; after anything else it ends as it was.
    await between(s);
    const { ended } = s;
    return finish(s, () => ({ ...ended, ended: undefined }));
  }
  // Resuming: keep a killed Builder's work, drop a killed setup's or check's leftovers. Before anything moves the phase,
  // or `setup` would take the Builder's new files for its own.
  if (leftNoise(s)) await discardNoise(s);
  else if (s.phase === "build") await commitAll(s, "Unfinished work from an interrupted run");
  // The answer comes first. One that was read already, with no spec to go on with, too. And a change that stops the
  // step, before that one goes on.
  if (s.question || (s.change && (!s.spec || s.change.drop))) await between(s);
  // A failed `lazyass update` publishes nothing, also if it was killed before it could say so.
  if (s.phase === "handover") return s.onlyUpdate && s.updateFailed ? endFailedUpdate(s) : handover(s);

  // The work is done: only the merge of main and the handover are left.
  if (s.updating || s.phase === "update") {
    await updateFromMain(s);
    return handover(s);
  }
  // Twice round if the Planner sends the spec back.
  while (!s.spec || (s.recipe === "feature" && (!s.plan || s.replan))) {
    if (!s.spec) await dispatch(s);
    if (s.recipe === "feature") await plan(s);
  }
  await setUp(s);
  // Only a feature has a plan, and by now it has one.
  const steps = s.recipe === "bugfix" ? bugfix : s.recipe === "cleanup" ? cleanup : quick;
  await (s.plan ? feature(s, s.plan) : steps(s));
  update(s, { phase: "update" });
  await updateFromMain(s);
  await handover(s);
}

/** The run itself, once the feature has its place. */
async function work(s: State) {
  try {
    await steered(s, () => recipe(s));
  } catch (e) {
    console.error(e);
    // As it was saved last, like after a kill: `s` may hold half of a step, such as a message without its effect.
    const reason = `${FAILED_INSIDE} ${messageOf(e)}\nTo go on from there: lazyass resume ${s.name}`;
    update(load(s.name) ?? s, { status: "stuck", reason });
  }
}

/** What `launch` starts: the feature's run, or for a paused one the reading of its messages. */
export async function run(name: string) {
  if (load(name)?.status === "paused") return readPaused(name);
  await runOn(name);
  // A message that came as it paused is read now. One that a usage limit held up stays for later.
  const s = load(name);
  if (s?.status === "paused" && !s.readsAt && !s.unread && pending(s).length) await readPaused(name);
}

/** Waits in the queue if it has to, then runs. */
async function runOn(name: string) {
  // Held while this process waits for a place. It is what makes a queued feature alive.
  let waiter: ReturnType<typeof lock>;
  try {
    for (let first = true; ; first = false) {
      if (!first) {
        await Bun.sleep(500);
        const s = load(name);
        if (s?.status !== "queued") return; // paused or cancelled, or another process runs it
        if (!seemsFree(s)) continue;
      }
      const held = lock(name, first ? 3000 : 100);
      if (!held) {
        if (first) throw new Error(`[${name}] is already running.`);
        continue; // a command has it for a moment
      }
      try {
        const s = load(name);
        if (!s) throw new Error(`[${name}] no such feature.`);
        const answered = s.status === "waiting" && pending(s).length > 0;
        const wanted = s.status === "running" || s.status === "queued" || answered;
        if (!(wanted || (s.status === "stuck" && (s.phase === "handover" || s.phase === "update")))) return;
        if (s.status === "stuck") rmSync(pauseFile(name), { force: true }); // left over from before it got stuck
        if (!isWhole(name)) {
          const reason = `Its worktree is incomplete: a cancel did not finish. Close what uses ${worktreeDir(name)}, then: lazyass cancel ${name}`;
          return update(s, { status: "stuck", reason });
        }
        if (enter(s)) {
          waiter?.close();
          waiter = undefined;
          return await work(s);
        }
      } finally {
        held.close();
      }
      // A little patience: whoever asks whether it is alive holds the file for a moment.
      waiter ??= lock(name, 100, "waiter.db");
      if (!waiter) return; // another process waits for this feature
    }
  } finally {
    waiter?.close();
  }
}
