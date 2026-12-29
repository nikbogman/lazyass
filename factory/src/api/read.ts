// What the API reads. It changes nothing and starts nothing.
import { join } from "node:path";

import { version } from "../../package.json";
import { projectNames, projects } from "../actions/projects.ts";
import { ActionError, existing } from "../actions/shared.ts";
import { detailsOf, statusOf, statusOfAll } from "../actions/status.ts";
import { places } from "../run/queue.ts";
import { home, LEVELS, messageOf, RECIPES, type State } from "../state.ts";
import { threadOf } from "./thread.ts";
import type { Info, Projects, Thread, Threads } from "./types.ts";

/** Why a thread can't be shown, once in the server's own output: the page asks for the list again and again. */
const told = new Map<string, string>();
function tell(name: string, e: unknown) {
  if (told.get(name) === messageOf(e)) return;
  told.set(name, messageOf(e));
  console.error(`[${name}] can't be shown:`, e);
}

/** Every thread that can be shown, and the names of the others: one of those must not take the list with it. */
export async function all(): Promise<Threads & Pick<Info, "damaged">> {
  const threads: Thread[] = [];
  const damaged: string[] = [];
  const [listed, projectOf] = await Promise.all([statusOfAll(), projectNames()]);
  for (const f of listed) {
    try {
      if (f.kind === "damaged") throw new Error(`${f.file} can't be read.`);
      if (f.state.name !== f.name) throw new Error(`The state in the folder ${f.name} is of ${f.state.name}.`);
      threads.push(threadOf(detailsOf(f.state, f.overlaps), projectOf(f.state.project)));
    } catch (e) {
      damaged.push(f.name);
      tell(f.name, e);
    }
  }
  return { threads, damaged };
}

/** What `read` gives of one thread. If its files don't allow that, it is refused as damaged. */
export async function ofThread<T>(name: string, read: (s: State) => T | Promise<T>): Promise<T> {
  try {
    const s = existing(name);
    if (s.name !== name) throw new Error(`The state in the folder ${name} is of ${s.name}.`);
    return await read(s);
  } catch (e) {
    if (e instanceof ActionError && e.code !== "failed") throw e; // that code is for a damaged state
    console.error(e);
    throw new ActionError("failed", `[${name}] is damaged: its files can't be read.`, { cause: e });
  }
}

export async function info(): Promise<Info> {
  const { damaged } = await all();
  const base = { version, recipes: [...RECIPES], levels: [...LEVELS], damaged };
  try {
    return { ...base, threads: places() };
  } catch (e) {
    return { ...base, settingsProblem: messageOf(e).replaceAll(join(home(), "config.toml"), "config.toml") };
  }
}

export async function thread(name: string): Promise<Thread> {
  const [details, projectOf] = await Promise.all([statusOf({ name }), projectNames()]);
  return threadOf(details, projectOf(details.state.project));
}

export async function allProjects(): Promise<Projects> {
  const found = await projects();
  return {
    projects: found.map(({ id, name, problem, config }) => {
      if (!config) return { id, name, problem };
      const { setup, check, copy, offLimits, preview, deploy, level } = config;
      return { id, name, problem, settings: { setup, check, copy, offLimits, preview, deploy, level } };
    }),
  };
}
