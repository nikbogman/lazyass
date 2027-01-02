// What the page says about a thread: its state in words, whose turn it is and which agent has it.
import type { Project, Thread } from "../../factory/src/api/types.ts";
import type { IconName } from "./icon.tsx";
import type { Live } from "./live.ts";

export const ROLES = {
  dispatcher: "hands out the work",
  explorer: "finds the cause",
  planner: "plans the steps",
  builder: "writes the code",
  reviewer: "reads the code",
  verifier: "tries it out",
};
export type Agent = keyof typeof ROLES;
const isAgent = (name: string | undefined): name is Agent => name !== undefined && Object.hasOwn(ROLES, name);

/** Colour means it is the user's turn. The class of each is in components.css. */
export const ICONS = {
  ask: "ask",
  stuck: "warn",
  ready: "check",
  work: "work",
  paused: "pause",
  next: "clock",
  done: "check",
  off: "cancel",
} satisfies Record<string, IconName>;

export const GROUPS = ["Your turn", "In progress", "On hold", "Finished"] as const;
export type Group = (typeof GROUPS)[number];
/** `inList`: what the list says instead, where the rest of the thread is not in sight. */
export type State = { kind: keyof typeof ICONS; group: Group; text: string; inList?: string };

const dateOf = (ms: number) => {
  const isThisYear = new Date(ms).getFullYear() === new Date().getFullYear();
  return new Date(ms).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    ...(isThisYear ? {} : { year: "numeric" }),
  });
};
export const timeOf = (ms: number) => {
  const time = new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  return new Date(ms).toDateString() === new Date().toDateString() ? time : `${dateOf(ms)}, ${time}`;
};

const isUpdating = (t: Thread) => t.step.startsWith("updating");

/** A message woke up finished or stuck work, and is being read. */
export const isReading = (t: Thread) => t.step.startsWith("reading");

/** Its pull request can't be changed anymore. */
export const isOver = (t: Thread) =>
  (t.status === "done" || t.status === "stuck") && (t.pullRequest === "merged" || t.pullRequest === "closed");

/** The task that is built now, from 1. */
export function taskNow(t: Thread): number | undefined {
  if (isUpdating(t)) return;
  const next = t.tasks.findIndex((task) => !task.done);
  return t.agent === "builder" && next >= 0 ? next + 1 : undefined;
}

function workText(t: Thread): string {
  if (isUpdating(t)) return "Updating from main";
  switch (t.agent) {
    case "dispatcher":
      return isReading(t) ? "Reading your message" : "Getting started";
    case "planner":
      return "Planning the steps";
    case "explorer":
      return t.step.startsWith("listing") ? "Looking for what can go" : "Looking for the cause";
    case "builder":
      return !taskNow(t) && t.step.startsWith("fixing, round") ? "Fixing what the review found" : "Building";
    case "reviewer":
      return "In review";
    case "verifier":
      return "Trying it in the app";
  }
  // No agent has it now.
  if (t.step.startsWith("setup")) return "Preparing a copy";
  if (t.step === "starting the app") return "Starting the app";
  if (t.step === "handover" || t.step === "blocked") return "Opening the pull request";
  return "Testing";
}

export function stateOf(t: Thread): State {
  if (isOver(t)) {
    if (t.isLeftOut)
      return {
        kind: "off",
        group: "Finished",
        text: `${t.pullRequest === "merged" ? "Merged" : "Closed"} without your change`,
      };
    if (t.pullRequest === "merged")
      return { kind: "done", group: "Finished", text: t.mergedAt ? `Merged ${dateOf(t.mergedAt)}` : "Merged" };
    return { kind: "off", group: "Finished", text: "Closed, not merged" };
  }
  switch (t.status) {
    case "waiting":
      return { kind: "ask", group: "Your turn", text: "Has a question" };
    case "stuck":
      return {
        kind: "stuck",
        group: "Your turn",
        text: "Stuck",
        inList: /^Checks still fail/.test(t.reason ?? "") ? "Stuck, the tests keep failing" : undefined,
      };
    case "stopped":
      return { kind: "stuck", group: "Your turn", text: "Stopped" };
    case "done":
      if (!t.prUrl) return { kind: "done", group: "Finished", text: "Done" };
      // Until GitHub was asked, nobody knows whether it can still be merged.
      return { kind: "ready", group: "Your turn", text: t.pullRequest === "open" ? "Ready to merge" : "Done" };
    case "running": {
      if (t.question) return { kind: "ask", group: "Your turn", text: "Has a question, still working" };
      if (t.limitUntil) return { kind: "next", group: "In progress", text: `Goes on at ${timeOf(t.limitUntil)}` };
      const [text, now] = [workText(t), taskNow(t)];
      const inList = now ? `${text}, task ${now} of ${t.tasks.length}` : undefined;
      return { kind: "work", group: "In progress", text, inList };
    }
    case "queued":
      return { kind: "next", group: "On hold", text: "Waits its turn" };
    case "paused":
      return { kind: "paused", group: "On hold", text: "Paused", inList: "Paused by you" };
    case "cancelled":
      return { kind: "off", group: "Finished", text: `Cancelled ${dateOf(t.updatedAt)}` };
  }
}

/** The agent that has the thread, or had it last. */
export function agentOf(t: Thread): Agent {
  if (t.status === "waiting") return "dispatcher";
  const last = t.agent ?? t.runs.at(-1)?.agent;
  return isAgent(last) ? last : "dispatcher";
}

/** What to call each thread beside others, by name: its title, with the name behind it if another has the same title. */
export function labelsOf(threads: Thread[]): Map<string, string> {
  const same = Map.groupBy(threads, (t) => t.title.toLowerCase().replace(/\s+/g, " "));
  const isAlone = new Set([...same.values()].flatMap((own) => (own.length === 1 ? own : [])));
  return new Map(
    threads.map((t) => [t.name, isAlone.has(t) || t.title === t.name ? t.title : `${t.title} (${t.name})`]),
  );
}

const KINDS = Object.keys(ICONS);
/** The threads of each group. What needs the user is sorted by what it is, and what is over by when that was. */
export function grouped(threads: Thread[]): { group: Group; threads: Thread[] }[] {
  const all = threads.map((t) => ({ t, state: stateOf(t) }));
  const kind = (s: State) => KINDS.indexOf(s.kind);
  return GROUPS.map((group) => {
    const own = all.filter((x) => x.state.group === group);
    if (group === "Your turn") own.sort((a, b) => kind(a.state) - kind(b.state));
    if (group === "Finished") own.sort((a, b) => (b.t.mergedAt ?? b.t.updatedAt) - (a.t.mergedAt ?? a.t.updatedAt));
    return { group, threads: own.map((x) => x.t) };
  }).filter((g) => g.threads.length > 0);
}

export type ProjectView = { id: string; name: string; threads: Thread[]; needsYou: number; note: string };

function noteOf(threads: Thread[]): string {
  if (!threads.length) return "No threads yet";
  const count = (is: (t: Thread, s: State) => boolean) => threads.filter((t) => is(t, stateOf(t))).length;
  const questions = count((_, s) => s.kind === "ask");
  const ready = count((_, s) => s.kind === "ready");
  const parts = [
    [questions, questions === 1 ? "question" : "questions"],
    [count((t, s) => s.kind === "stuck" && t.status === "stuck"), "stuck"],
    [count((t) => t.status === "stopped"), "stopped"],
    [ready, "ready"],
  ] as const;
  const said = parts.flatMap(([n, what]) => (n ? `${n} ${what}` : []));
  if (said.length === 1 && ready) return `${ready} ready to merge`;
  return said.join(", ") || "Nothing needs you";
}

/** Every project, with those of threads whose own project is no longer connected. By name, so the order never changes. */
export function projectsOf({ threads, projects = [] }: Live): ProjectView[] {
  const byId = new Map<string, Pick<Project, "id" | "name"> & { threads: Thread[] }>();
  for (const { id, name } of projects) byId.set(id, { id, name, threads: [] });
  for (const t of threads?.values() ?? []) {
    const project = byId.get(t.projectId) ?? { id: t.projectId, name: t.project, threads: [] };
    project.threads.push(t);
    byId.set(t.projectId, project);
  }
  return [...byId.values()]
    .sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1))
    .map((p) => ({
      ...p,
      needsYou: p.threads.filter((t) => stateOf(t).group === "Your turn").length,
      note: noteOf(p.threads),
    }));
}
