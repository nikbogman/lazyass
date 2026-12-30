// The components of the design, with its class names.
import { type MouseEvent, type ReactNode, type Ref, useLayoutEffect, useRef, useState } from "react";

import type { Thread } from "../../factory/src/api/types.ts";
import { isFlag, maybe } from "../../factory/src/guards.ts";
import { detailsPath, newPath, projectPath, threadPath } from "./address.ts";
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
import { useStored } from "./storage.ts";
import {
  type Agent,
  agentOf,
  type Group,
  grouped,
  ICONS,
  labelsOf,
  type ProjectView,
  ROLES,
  type State,
  stateOf,
} from "./view.ts";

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

function Row(props: { thread: Thread; label?: string; isOpen: boolean; inSidebar: boolean }) {
  const { thread, label = thread.title, isOpen, inSidebar } = props;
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
        <span className="name" title={inSidebar ? label : undefined}>
          {thread.title}
          {label === thread.title ? null : <span className="own"> ({thread.name})</span>}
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

/** `labels`: see `labelsOf`. */
type InList = { threads: Thread[]; labels: Map<string, string>; open?: string; inSidebar: boolean };
/** Closed or open as the user left it, for as long as the tab is there. `id`: where that is kept. */
function GroupOf({ id, group, threads, labels, open, inSidebar }: InList & { id: string; group: Group }) {
  const [chosen, choose] = useStored<boolean | undefined>(id, maybe(isFlag), undefined);
  const isOpenAtFirst = group !== "Finished" && !(inSidebar && group === "On hold");
  const isOpen = chosen ?? (isOpenAtFirst || threads.some((t) => t.name === open));
  return (
    <details
      className="group"
      open={isOpen}
      // It also comes after a change that the user did not make. Then the two are the same.
      onToggle={({ currentTarget }) => currentTarget.open !== isOpen && choose(currentTarget.open)}
    >
      <summary>
        <Icon name="down" size={16} />
        <h2>{group}</h2>
        <span className="n">
          {threads.length}
          <span className="sr">{threads.length === 1 ? " thread" : " threads"}</span>
        </span>
      </summary>
      <div className="rows">
        {threads.map((t) => (
          <Row key={t.name} thread={t} label={labels.get(t.name)} isOpen={t.name === open} inSidebar={inSidebar} />
        ))}
      </div>
    </details>
  );
}

/** A project's threads by whose turn it is. In the sidebar, what is on hold or finished is closed at first. */
export function Groups({ project, threads, ...rest }: Omit<InList, "labels"> & { project: string }) {
  const labels = labelsOf(threads);
  return grouped(threads).map(({ group, threads: own }) => {
    const id = `group:${rest.inSidebar ? "sidebar" : "list"}:${project}:${group}`;
    return <GroupOf key={id} id={id} group={group} threads={own} labels={labels} {...rest} />;
  });
}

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
  const { isConnected, isLoggedOut, threads } = useLive();
  if (isConnected) return null;
  return (
    <Notice again={{ label: "Try again", onClick: connect }}>
      {isLoggedOut ? (
        <>
          The page was started again, so this browser is not logged in anymore. Run <code>lazyass app</code> in a
          terminal, then go on here. What you typed stays.
        </>
      ) : (
        "No connection."
      )}
      {threads ? " You see what was loaded last." : ""}
    </Notice>
  );
}

export function Copy({ text, label }: { text: string; label: string }) {
  const [isCopied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <button type="button" className="icon-btn" aria-label={isCopied ? "Copied" : label} onClick={() => void copy()}>
      <Icon name={isCopied ? "check" : "copy"} />
    </button>
  );
}

/** A screen that is not part of a conversation. `of`: what it belongs to. */
export const Screen = (props: {
  title: string;
  of?: string;
  /** Where a narrow window goes back to. A wide one has the sidebar. */
  back?: string;
  right?: ReactNode;
  children: ReactNode;
}) => (
  <main>
    <title>{props.of ? `${props.title} · ${props.of}` : props.title}</title>
    <div className="stack">
      <div className="top">
        <div className="head">
          {props.back ? (
            <span className="back narrow-only">
              <a className="icon-btn plain" href={props.back} aria-label="Back">
                <Icon name="back" size={24} />
              </a>
            </span>
          ) : null}
          <h1 className="title">{props.title}</h1>
          {props.right}
        </div>
        {props.of ? (
          <div className="under">
            <span className="muted">{props.of}</span>
          </div>
        ) : null}
      </div>
      <Offline />
      {props.children}
    </div>
  </main>
);

/** The one way to send. `choice`: an answer that was tapped, and goes along with what is typed. */
export function Composer(props: {
  label: string;
  text: string;
  choice?: string;
  onType: (text: string) => void;
  onSend: () => void;
}) {
  const { label, text, choice, onType, onSend } = props;
  return (
    <form
      className={`composer${choice === undefined ? "" : " has-answer"}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim() || choice !== undefined) onSend();
      }}
    >
      {choice === undefined ? null : (
        <p className="chosen note">
          <Icon name="check" size={16} />
          <span>
            <span className="sr">Your answer: </span>
            {choice}
          </span>
        </p>
      )}
      <input
        type="text"
        aria-label={label}
        placeholder={label}
        autoComplete="off"
        enterKeyHint="send"
        value={text}
        onChange={(e) => onType(e.target.value)}
      />
      <button type="submit" className="icon-btn send" aria-label={choice === undefined ? "Send" : "Send answer"}>
        <Icon name="send" />
      </button>
    </form>
  );
}

export const NewRequest = ({ project, kind }: { project: string; kind: "primary" | "secondary" | "small" }) => (
  <a className={`btn btn-${kind === "small" ? "secondary btn-s" : kind}`} href={newPath(project)}>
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

/** How many threads need the user. */
export const Count = ({ n, where = "" }: { n: number; where?: string }) =>
  n ? (
    <span className="badge">
      {n}
      <span className="sr">{` need${n === 1 ? "s" : ""} you${where}`}</span>
    </span>
  ) : null;

/** The folder stands for all projects. Its number counts what needs the user in the other ones. */
export const AllProjects = ({ others }: { others: number }) => (
  <span className="all-ico">
    <Icon name="folder" size={24} />
    <Count n={others} where=" in other projects" />
  </span>
);

/** The narrow screen's way through a project. */
export const Tabs = ({ project, at }: { project: ProjectView; at: "threads" | "details" }) => (
  <nav className="tabs" aria-label="In this project">
    <a href={projectPath(project.id)} aria-current={at === "threads" ? "page" : undefined}>
      <span className="ico">
        <Icon name="list" size={24} />
      </span>
      Threads
      <Count n={project.needsYou} />
    </a>
    <a href={detailsPath(project.id)} aria-current={at === "details" ? "page" : undefined}>
      <span className="ico">
        <Icon name="doc" size={24} />
      </span>
      Details
    </a>
  </nav>
);
