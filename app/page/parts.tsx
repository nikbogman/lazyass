// The components of the design, with its class names.
import { type MouseEvent, type ReactNode, type Ref, useLayoutEffect, useRef } from "react";

import type { Thread } from "../../factory/src/api/types.ts";
import { newPath, projectPath, threadPath } from "./address.ts";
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

/** The one way to say that something failed. `again` tries it once more. */
export const Notice = ({
  children,
  again,
  onRemove,
}: {
  children: ReactNode;
  again?: { label: string; onClick: () => void; ref?: Ref<HTMLButtonElement> };
  onRemove?: () => void;
}) => (
  <div className="notice" role="alert">
    <Icon name="warn" />
    <div className="txt">{children}</div>
    {onRemove ? (
      <button type="button" className="btn btn-tertiary btn-s" onClick={onRemove}>
        Remove
      </button>
    ) : null}
    {again ? (
      <button ref={again.ref} type="button" className="btn btn-secondary btn-s" onClick={again.onClick}>
        {again.label}
      </button>
    ) : null}
  </div>
);

/** Says that there is no connection, for as long as that is so. */
export function Offline() {
  const { isConnected, threads } = useLive();
  if (isConnected) return null;
  return (
    <Notice again={{ label: "Try again", onClick: connect }}>
      No connection.{threads ? " You see what was loaded last." : ""}
    </Notice>
  );
}

/** The one way to send. */
export function Composer(props: { label: string; text: string; onType: (text: string) => void; onSend: () => void }) {
  const { label, text, onType, onSend } = props;
  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) onSend();
      }}
    >
      <input
        type="text"
        aria-label={label}
        placeholder={label}
        autoComplete="off"
        enterKeyHint="send"
        value={text}
        onChange={(e) => onType(e.target.value)}
      />
      <button type="submit" className="icon-btn send" aria-label="Send">
        <Icon name="send" />
      </button>
    </form>
  );
}

type RequestLink = { project: string; kind: "primary" | "secondary" | "small"; onClick?: () => void };
export const NewRequest = ({ project, kind, onClick }: RequestLink) => (
  <a className={`btn btn-${kind === "small" ? "secondary btn-s" : kind}`} href={newPath(project)} onClick={onClick}>
    <Icon name="plus" />
    New request
  </a>
);

/** Lies over the page until it is closed: with Escape, with a tap outside, or by what is in it. */
export function Modal(props: {
  className: string;
  label: string;
  /** What has the focus at first. */
  focus: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const { className, label, focus, onClose, children } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const opened = dialog.current;
    opened?.showModal();
    opened?.querySelector<HTMLElement>(focus)?.focus(); // `autoFocus` comes before the dialog is open
    return () => opened?.close(); // gives the focus back to what opened it
  }, [focus]);
  const closeOutside = (e: MouseEvent<HTMLDialogElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const isInside = e.clientX >= box.left && e.clientX <= box.right && e.clientY >= box.top && e.clientY <= box.bottom;
    if (e.target === e.currentTarget && !isInside) e.currentTarget.close();
  };
  return (
    <dialog ref={dialog} className={className} aria-label={label} onClick={closeOutside} onClose={onClose}>
      {children}
    </dialog>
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
