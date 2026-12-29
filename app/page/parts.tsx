// The components of the design, with its class names.
import type { ReactNode } from "react";

import type { Thread } from "../../factory/src/api/types.ts";
import { projectPath, threadPath } from "./address.ts";
import builderWorking from "./characters/builder-working.svg";
import builder from "./characters/builder.svg";
import dispatcherWorking from "./characters/dispatcher-working.svg";
import dispatcher from "./characters/dispatcher.svg";
import explorerWorking from "./characters/explorer-working.svg";
import explorer from "./characters/explorer.svg";
import plannerWorking from "./characters/planner-working.svg";
import planner from "./characters/planner.svg";
import reviewerWorking from "./characters/reviewer-working.svg";
import reviewer from "./characters/reviewer.svg";
import verifierWorking from "./characters/verifier-working.svg";
import verifier from "./characters/verifier.svg";
import { Icon } from "./icon.tsx";
import { connect, useLive } from "./live.ts";
import { type Agent, agentOf, grouped, ICONS, type ProjectView, ROLES, type State, stateOf } from "./view.ts";

const FACES: Record<Agent, { still: string; working: string }> = {
  dispatcher: { still: dispatcher, working: dispatcherWorking },
  explorer: { still: explorer, working: explorerWorking },
  planner: { still: planner, working: plannerWorking },
  builder: { still: builder, working: builderWorking },
  reviewer: { still: reviewer, working: reviewerWorking },
  verifier: { still: verifier, working: verifierWorking },
};
/** It moves only while that agent works. */
const Face = ({ agent, isWorking = false }: { agent: Agent; isWorking?: boolean }) => (
  <img src={FACES[agent][isWorking ? "working" : "still"]} width={40} height={40} alt="" />
);

export const Chip = ({ kind, text }: State) => (
  <span className={`chip s-${kind}`}>
    <Icon name={ICONS[kind]} size={16} />
    {text}
  </span>
);

function Row({ thread, isOpen, inSidebar }: { thread: Thread; isOpen: boolean; inSidebar: boolean }) {
  const { kind, text, inList = text } = stateOf(thread);
  return (
    <a
      className={`row s-${kind}${isOpen ? " is-open" : ""}`}
      href={threadPath(thread.name)}
      aria-current={isOpen || undefined}
    >
      <span className="tile">
        <Face agent={agentOf(thread)} isWorking={kind === "work" && thread.agent !== undefined} />
      </span>
      <span className="txt">
        <span className="name" title={inSidebar ? thread.title : undefined}>
          {thread.title}
        </span>
        <span className="state">
          <Icon name={ICONS[kind]} size={16} />
          <span>{inList}</span>
        </span>
      </span>
      {inSidebar ? null : <Icon name="next" />}
    </a>
  );
}

/** The threads by whose turn it is. In the sidebar, what is on hold or finished is closed at first. */
export const Groups = ({ threads, open, inSidebar }: { threads: Thread[]; open?: string; inSidebar: boolean }) =>
  grouped(threads).map(({ group, threads: own }) => {
    const isOpen = group !== "Finished" && !(inSidebar && group === "On hold");
    return (
      <details key={group} className="group" open={isOpen || own.some((t) => t.name === open)}>
        <summary>
          <Icon name="down" size={16} />
          <h2>{group}</h2>
          <span className="n">
            {own.length}
            <span className="sr">{own.length === 1 ? " thread" : " threads"}</span>
          </span>
        </summary>
        <div className="rows">
          {own.map((t) => (
            <Row key={t.name} thread={t} isOpen={t.name === open} inSidebar={inSidebar} />
          ))}
        </div>
      </details>
    );
  });

export const Mine = ({ children }: { children: string }) => (
  <p className="mine">
    <span className="sr">You: </span>
    {children}
  </p>
);

/** `isFirst`: what an agent does is said once on a screen, the first time it speaks. */
export const Says = ({ agent, isFirst, children }: { agent: Agent; isFirst: boolean; children: ReactNode }) => (
  <div className="agent">
    <div className="who">
      <span className="face">
        <Face agent={agent} />
      </span>
      <span className="strong">{agent[0]!.toUpperCase() + agent.slice(1)}</span>
      {isFirst ? <span className="role">{ROLES[agent]}</span> : null}
    </div>
    {children}
  </div>
);

const MARKS = { done: ["check", "Done: "], now: ["work", "Now: "], then: ["clock", "Next: "] } as const;
export const Tasks = ({ tasks, now }: { tasks: Thread["tasks"]; now?: number }) =>
  tasks.length ? (
    <ul className="tasks">
      {tasks.map(({ title, done }, i) => {
        const mark = done ? "done" : i + 1 === now ? "now" : "then";
        const [icon, said] = MARKS[mark];
        return (
          // Two tasks may have the same title, and they never change places.
          <li key={i} className={mark}>
            <Icon name={icon} />
            <span>
              <span className="sr">{said}</span>
              {title}
            </span>
          </li>
        );
      })}
    </ul>
  ) : null;

/** Says that there is no connection, for as long as that is so. */
export function Offline() {
  const { isConnected, threads } = useLive();
  if (isConnected) return null;
  return (
    <div className="notice" role="alert">
      <Icon name="warn" />
      <div className="txt">No connection.{threads ? " You see what was loaded last." : ""}</div>
      <button type="button" className="btn btn-secondary btn-s" onClick={connect}>
        Try again
      </button>
    </div>
  );
}

export const Empty = ({ title, text, children }: { title: string; text: string; children?: ReactNode }) => (
  <div className="empty">
    <h2 className="heading">{title}</h2>
    <p className="muted">{text}</p>
    {children}
  </div>
);

export const Count = ({ n, what }: { n: number; what: string }) =>
  n ? (
    <span className="badge">
      {n}
      <span className="sr"> {what}</span>
    </span>
  ) : null;

/** The folder stands for all projects. Its number counts what needs the user in the other ones. */
export const AllProjects = ({ others }: { others: number }) => (
  <span className="all-ico">
    <Icon name="folder" size={24} />
    <Count n={others} what="need you in other projects" />
  </span>
);

/** The narrow screen's way through a project. */
export const Tabs = ({ project }: { project: ProjectView }) => (
  <nav className="tabs" aria-label="In this project">
    <a href={projectPath(project.id)} aria-current="page">
      <span className="ico">
        <Icon name="list" size={24} />
      </span>
      Threads
      <Count n={project.needsYou} what="need you" />
    </a>
  </nav>
);
