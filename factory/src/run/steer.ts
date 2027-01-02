// Steering a live feature: the user's messages, and questions to the user. A message is read at once (reading.ts). What
// it changes is applied here, between two steps.
import { rmSync, writeFileSync } from "node:fs";

import { stateFile } from "../agents/files.ts";
import { withRecipe } from "../agents/parse.ts";
import { changedRecipe } from "../agents/roles.ts";
import { discardNoise, hasChanges, headOf, refOf } from "../branch.ts";
import { git, gitTry, isAncestor } from "../git.ts";
import { lock } from "../lock.ts";
import { worktreeDir } from "../paths.ts";
import { fresh, LEFT_OUT, load, MAYBE_READY, type State, type Status, update } from "../state.ts";
import { beforePause, block, Blocked, Halt, pauseIfAsked, Redirect } from "./end.ts";
import { mailLock, pauseFile, pending } from "./mail.ts";
import { dropText, markStuck } from "./pull-request.ts";
import { type Reader, reader } from "./reading.ts";

const LOOK_MS = 300;

/** Of the one run of this process. */
let mail: Reader;
/** A change that ends the feature, as it is being ended. It is saved as applied with that end. */
let taken: State["change"];
let isApplying = false;

// After a failed reading the change stays saved, for when the feature goes on.
const isDue = (s: State) => !!s.change && s.change !== taken && !mail.isBroken();

/**
 * Throws away what the unfinished task did: its commits, what is not committed, and its notes. The finished tasks and
 * the files that `copy` and `setup` brought stay. Again after a kill, it changes nothing more.
 */
async function dropTask(s: State) {
  const job = s.begun;
  // Work that was pushed, or that has ended, is no unfinished task.
  if (typeof job !== "object" || s.ended || s.blocked) return;
  const wt = worktreeDir(s.name);
  // An agent may have checked out something else: no branch but the feature's own is ever moved.
  const head = (await gitTry(wt, ["symbolic-ref", "-q", "HEAD"])).out.trim();
  if (head !== refOf(s.name) || !(await isAncestor(wt, job.from, head))) return;
  await git(wt, ["reset", "--quiet", "--hard", job.from, "--"]);
  await discardNoise(s);
  writeFileSync(stateFile(s, "progress.md"), job.progress);
}

/** Makes the change that was read: what is left is built again, with fresh attempts and review rounds. */
async function apply(s: State) {
  const change = s.change;
  if (!change || !isDue(s)) return;
  s.updateFailed = undefined;
  s.onlyUpdate = undefined;
  if (change.drop) {
    isApplying = true;
    try {
      await dropTask(s);
    } finally {
      isApplying = false;
    }
  }
  if ("stop" in change) {
    // An accepted change keeps its spec, which the next message is read with.
    const { spec, recipe, why, title = s.title } = change;
    if (spec) {
      writeFileSync(stateFile(s, "spec.md"), spec);
      Object.assign(s, { spec, recipe, why, title, replan: !!s.plan });
    }
    taken = change;
    block(s, `${change.stop}\nTo go on, say what to do instead: lazyass steer ${s.name} <words>`);
  }
  isApplying = true; // no reading may begin while the state is between the old spec and the new one
  try {
    let { recipe, why, spec } = change;
    // The work may have gone further since it was read, and moved up, for one. Bugfix and cleanup begin on untouched
    // code. Only a plan can go on from work that is there.
    const isBegun = changedRecipe(s) === "feature" && recipe !== "feature";
    if (isBegun || ((recipe === "bugfix" || recipe === "cleanup") && (await hasChanges(s)))) {
      recipe = "feature";
      why = `feature: goes on from earlier work (${change.why})`;
      spec = withRecipe(spec, why);
    }
    // What was tried for the finished work stays with it until the change is tried.
    const before =
      s.app?.before ?? (change.wasDone ? s.messages?.findLast((m) => m.goal !== undefined)?.id : undefined);
    writeFileSync(stateFile(s, "spec.md"), spec);
    dropText(s.name);
    update(s, {
      change: undefined,
      finished: undefined,
      ended: undefined,
      changedFrom: change.wasDone ? await headOf(s) : s.changedFrom,
      spec,
      title: change.title ?? s.title,
      why,
      recipe,
      replan: !!s.plan,
      phase: recipe === "feature" ? "plan" : "setup",
      specProblem: undefined,
      blocked: undefined,
      ...fresh,
      green: false,
      app: s.app && before ? { ...s.app, passed: false, before } : undefined,
      fixed: s.reviews.length,
      task: s.plan ? s.task : 0,
      roundsFrom: s.reviews.length,
    });
  } finally {
    isApplying = false;
  }
  throw new Redirect();
}

/**
 * Reads what is left and makes the change, before a new attempt. An open question waits for the end of the task. An
 * update from main is never cut short.
 */
export async function readMail(s: State) {
  if (s.updating) return;
  await mail.settle();
  await apply(s);
}

/** Between two steps, never in the middle of an agent. */
export async function between(s: State) {
  if (s.updating) return pauseIfAsked(s);
  await mail.settle(); // a pause lets the message be read first
  await pauseIfAsked(s);
  await apply(s);
  // A task that was begun is finished first, unless the work is stuck.
  if (s.question && (!s.begun || s.blocked) && !mail.isBroken()) await ask(s, s.question);
}

type End = Status & { phase?: State["phase"]; ended?: undefined };
/** Saves how the run ends, but only once no message is left to handle. `end` is asked then: a message can change it. */
export async function finish(s: State, end: () => End) {
  const asks = () => s.question !== undefined && end().status !== "waiting" && !mail.isBroken();
  for (;;) {
    const held = mailLock(s.name);
    try {
      if (!mail.isBusy() && !isDue(s) && !asks()) {
        update(s, { ...end(), change: mail.isBroken() && s.change !== taken ? s.change : undefined });
        rmSync(pauseFile(s.name), { force: true });
        return;
      }
    } finally {
      held.close();
    }
    await mail.settle();
    await apply(s);
    if (asks()) await ask(s, s.question!);
  }
}

/** How it ends once its pull request is up to date: as done, or as stuck with a draft. */
export const finishPublished = (s: State, prUrl = "") =>
  finish(s, () => (s.blocked ? { status: "stuck", reason: s.blocked } : { status: "done", prUrl }));

export async function ask(s: State, question: string): Promise<never> {
  s.question = question;
  await finish(s, () => ({ status: "waiting", question: s.question ?? question }));
  throw new Halt();
}

/** Stuck with nothing pushed. A pull request from before is no longer ready: the change to it is not done. */
async function endBlocked(s: State, reason: string) {
  let all = reason;
  if (s.prUrl && !LEFT_OUT.test(reason))
    all = await markStuck(s, s.prUrl, reason).catch((e: unknown) => {
      console.error(e);
      return `${reason}\n${MAYBE_READY}`;
    });
  await finish(s, () => ({ status: "stuck", phase: "blocked", reason: all, ended: undefined }));
}

/** For an end that does not go through `finish`: the message being read is saved first. */
export const quiet = () => mail.stop();

/**
 * Reads the messages to a paused feature: it takes no place, nothing is built and it stays paused. "reader.db" says
 * that this process is at it, so that `resume` and `cancel` can stop it: a message it had not saved is read again.
 */
export async function readPaused(name: string) {
  // The run that just paused may still be on its way out.
  let held = lock(name, 10_000);
  if (!held) return;
  let up: ReturnType<typeof lock>;
  const leave = () => {
    up?.close();
    held?.close();
    up = held = undefined;
  };
  try {
    const s = load(name);
    // Without a spec there is nothing to read a message with.
    if (s?.status !== "paused" || !s.spec) return;
    update(s, { pid: process.pid, readsAt: undefined, unread: undefined });
    up = lock(name, 1000, "reader.db");
    const dispatcher = reader(s);
    for (;;) {
      // Under the mail lock: a message left now is either seen here, or finds this process gone.
      const post = mailLock(name);
      try {
        // A usage limit that a pause cut short stays: then the message waits for the run.
        if (dispatcher.isBroken() || (s.readsAt ?? 0) > Date.now() || !pending(s).length) return leave();
      } finally {
        post.close();
      }
      await dispatcher.beforePause(); // reads all of them, and waits for a usage limit
    }
  } finally {
    leave();
  }
}

/** Runs the steps to their end, from the top again after each change of direction. Messages are read all along. */
export async function steered(s: State, steps: () => Promise<unknown>) {
  mail = reader(s);
  beforePause(() => mail.beforePause());
  // Of the run before: every message it left unread is read again.
  if (s.readsAt || s.unread) update(s, { readsAt: undefined, unread: undefined });
  const look = setInterval(() => {
    // The first Dispatcher writes the spec that a message is read with. An ended one reads before anything else.
    if (s.status === "running" && !s.ended && s.phase !== "dispatch" && !isApplying) mail.look();
  }, LOOK_MS);
  let next = steps;
  try {
    for (;;) {
      try {
        await next();
        return;
      } catch (e) {
        if (e instanceof Blocked) next = () => endBlocked(s, e.message);
        else if (e instanceof Halt) return;
        else if (e instanceof Redirect) next = steps;
        else throw e;
      }
    }
  } finally {
    clearInterval(look);
    await mail.stop();
  }
}
