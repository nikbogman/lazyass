// Does one action of the API and prints the answer: the HTTP status, and then the JSON. The server starts this as a
// process of its own, with the parts of the address as arguments and the body on stdin.
import { cancel } from "../actions/cancel.ts";
import { clean } from "../actions/clean.ts";
import { pause, resume } from "../actions/pause.ts";
import { folderOf } from "../actions/projects.ts";
import { setPlaces } from "../actions/settings.ts";
import { ActionError, checkName, revive, SENT_OTHER } from "../actions/shared.ts";
import { start } from "../actions/start.ts";
import { steer } from "../actions/steer.ts";
import { updateFeature } from "../actions/update.ts";
import { notFound, report, safely, send } from "./answer.ts";
import { emptyRequest, messageRequest, pauseRequest, settingsRequest, startRequest } from "./body.ts";
import { info, thread } from "./read.ts";
import type { Changed, Cleaned } from "./types.ts";

const changed = async (name: string, note?: string): Promise<Changed> => ({ thread: await thread(name), note });

/** The user's words as the command takes them too. */
const tidy = (words: string) => words.replaceAll("\r\n", "\n").trim();

const notAllowed = (name: string, why: string) => new ActionError("not_allowed", `[${name}] ${why}`);
const waits = "waits for an answer, so nothing is running.";

async function startThread(body: string): Promise<Changed> {
  const o = startRequest(body);
  const project = await folderOf(o.project, o.from === undefined ? undefined : checkName(o.from));
  if (project === undefined) throw new ActionError("not_found", "There is no project with this id.");
  const { name } = await start({ ...o, project, request: tidy(o.request) });
  const started = await changed(name);
  if (started.thread.projectId !== o.project) throw SENT_OTHER();
  return started;
}

/** What was asked for already is no refusal: the same request may come twice. */
const onThread: Record<string, (name: string, body: string) => Promise<Changed>> = {
  async messages(name, body) {
    const { id, text } = messageRequest(body);
    await steer({ name, words: tidy(text), id });
    return changed(name);
  },
  async pause(name, body) {
    const { now = false } = pauseRequest(body);
    const r = await pause({ name, now });
    if (r.kind === "waiting") throw notAllowed(name, waits);
    if (r.kind === "not_running") throw notAllowed(name, `is ${r.status}: nothing to pause.`);
    return changed(name);
  },
  async resume(name, body) {
    emptyRequest(body);
    const r = await resume({ name });
    if (r.kind === "waiting") throw notAllowed(name, waits);
    if (r.kind === "not_paused" && r.status === "paused")
      throw new ActionError("failed", `[${name}] is busy. Try again in a moment.`);
    if (r.kind === "not_paused" && r.status !== "running") throw notAllowed(name, `is ${r.status}: nothing to resume.`);
    return changed(name);
  },
  async cancel(name, body) {
    emptyRequest(body);
    const r = await cancel({ name });
    if (r.kind === "cleaned_up") throw notAllowed(name, "is done and cleaned up: nothing to cancel.");
    const why = r.kind === "cancelled" ? r.pullRequest?.notClosed : undefined;
    if (why === undefined) return changed(name);
    report(`[${name}] Its pull request could not be closed: ${why}`);
    return changed(name, "Its pull request could not be closed. Close it on GitHub.");
  },
  async update(name, body) {
    emptyRequest(body);
    const r = await updateFeature({ name });
    if (r.kind === "refused")
      throw new ActionError("not_allowed", `[${name}] ${r.text}`, { full: `[${name}] ${r.why}` });
    return changed(name);
  },
};

async function cleanAll(body: string): Promise<Cleaned> {
  emptyRequest(body);
  const { outcomes, freed } = await clean();
  const threads = outcomes.map((o): Cleaned["threads"][number] => {
    if (o.kind !== "cleaned") {
      if (o.why !== o.text) report(`[${o.name}] ${o.why}`);
      return { name: o.name, result: o.kind, why: o.text };
    }
    const why = o.keptBranch && `Its branch ${o.keptBranch} could not be deleted.`;
    return { name: o.name, result: o.kind, why };
  });
  return { threads, freedBytes: freed };
}

async function act([resource, name, action = ""]: string[], body: string): Promise<Response> {
  if (name !== undefined) {
    const run = onThread[action];
    return run ? send(await run(name, body)) : notFound();
  }
  switch (resource) {
    case "threads":
      return send(await startThread(body));
    case "clean":
      return send(await cleanAll(body));
    case "settings":
      setPlaces(settingsRequest(body).threads);
      return send(await info());
    case "revive": // only the server itself asks for this
      revive();
      return send({});
    default:
      return notFound();
  }
}

const body = await Bun.stdin.text();
const answer = await safely(() => act(process.argv.slice(2), body));
await Bun.write(Bun.stdout, `${answer.status}\n${await answer.text()}`);
