// What the API reads. It changes nothing and starts nothing.
import { version } from "../../package.json";
import type { overlaps } from "../actions/overlap.ts";
import { projectNames, projects } from "../actions/projects.ts";
import { ActionError, existing } from "../actions/shared.ts";
import { detailsOf, statusOf, statusOfAll } from "../actions/status.ts";
import { LEVELS } from "../config.ts";
import { messageOf } from "../errors.ts";
import { places } from "../run/queue.ts";
import { RECIPES, type State } from "../state.ts";
import { report } from "./answer.ts";
import { threadOf } from "./thread.ts";
import type { Info, Projects, Thread, Threads } from "./types.ts";

/** Reports each problem once: the page asks for the same lists again and again. */
const told = new Map<string, string>();
export function tell(what: string, e: unknown) {
  if (told.get(what) === messageOf(e)) return;
  told.set(what, messageOf(e));
  report(`${what}: ${messageOf(e)}`);
}

/** Every thread that can be shown, and the names of the others: one of those must not take the list with it. */
export async function all(
  o: { names?: Awaited<ReturnType<typeof projectNames>>; findOverlaps?: typeof overlaps } = {},
): Promise<Threads & Pick<Info, "damaged">> {
  const threads: Thread[] = [];
  const damaged: string[] = [];
  const [listed, projectOf] = await Promise.all([statusOfAll(o.findOverlaps), o.names ?? projectNames()]);
  for (const f of listed) {
    try {
      if (f.kind === "damaged") throw new Error(`${f.file} can't be read.`);
      if (f.state.name !== f.name) throw new Error(`The state in the folder ${f.name} is of ${f.state.name}.`);
      threads.push(threadOf(detailsOf(f.state, f.overlaps), projectOf(f.state.project)));
    } catch (e) {
      damaged.push(f.name);
      tell(`[${f.name}] can't be shown`, e);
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
    report(e);
    throw new ActionError("failed", `[${name}] is damaged: its files can't be read.`, { cause: e });
  }
}

export async function info(): Promise<Info> {
  const { damaged } = await all();
  const base = { version, recipes: [...RECIPES], levels: [...LEVELS], damaged };
  try {
    return { ...base, threads: places() };
  } catch (e) {
    if (!(e instanceof ActionError)) throw e;
    tell("Settings", e);
    return { ...base, settingsProblem: e.text };
  }
}

export async function thread(name: string): Promise<Thread> {
  const [details, projectOf] = await Promise.all([statusOf({ name }), projectNames()]);
  return threadOf(details, projectOf(details.state.project));
}

export async function allProjects(): Promise<Projects> {
  const found = await projects();
  return {
    projects: found.map(({ id, name, problem: found, config, map }) => {
      if (found) tell(`Project ${name}`, found);
      const problem = found?.text;
      if (map && "failed" in map) tell(`The feature map of ${name}`, map.failed);
      const screens = map && ("files" in map ? { all: map.files, changed: map.behind } : ("unreadable" as const));
      if (!config) return { id, name, problem };
      const { setup, check, copy, offLimits, preview, deploy, level } = config;
      return { id, name, problem, settings: { setup, check, copy, offLimits, preview, deploy, level }, screens };
    }),
  };
}
