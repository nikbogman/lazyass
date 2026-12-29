// An opened thread: what the user asked, what was said since, and how it stands now.
import type { ReactNode } from "react";

import type { Thread } from "../../factory/src/api/types.ts";
import { projectPath } from "./address.ts";
import { Icon } from "./icon.tsx";
import { useLive } from "./live.ts";
import { isWebAddress, Led, Markdown } from "./markdown.tsx";
import { Chip, Mine, Offline, Says, Tasks } from "./parts.tsx";
import { type Agent, agentOf, stateOf, taskNow, timeOf } from "./view.ts";

const Lead = ({ children }: { children: ReactNode }) => <h2 className="heading">{children}</h2>;

function PullRequest({ url, kind, children }: { url?: string; kind: "primary" | "secondary"; children: string }) {
  if (!isWebAddress(url)) return null;
  return (
    <a className={`btn btn-${kind}`} href={url} target="_blank" rel="noreferrer">
      {children}
      <Icon name="out" />
    </a>
  );
}

function doneOf({ tasks }: Thread, one: string, more: string): string {
  const done = tasks.filter((t) => t.done).length;
  return `${done} of ${tasks.length} tasks ${done === 1 ? one : more} done`;
}

function Working({ thread }: { thread: Thread }) {
  if (thread.agent === "dispatcher" && thread.step === "dispatch")
    return (
      <>
        <Lead>I'm working out who should take this</Lead>
        <p>You don't need to do anything. If something is unclear, I ask here.</p>
      </>
    );
  const now = taskNow(thread);
  const isReviewed = thread.agent === "builder" && thread.recipe !== undefined && thread.recipe !== "quick";
  return (
    <>
      <Lead>{now ? `Building task ${now} of ${thread.tasks.length}` : stateOf(thread).text}</Lead>
      <Tasks tasks={thread.tasks} now={now} />
      <p>Nothing needed from you.{isReviewed ? " The Reviewer looks at it when I'm done." : ""}</p>
    </>
  );
}

function Queued({ running }: { running: number }) {
  const { places } = useLive();
  const isFull = places !== undefined && running >= places;
  return (
    <>
      <Lead>This one waits its turn</Lead>
      <p>
        {isFull ? `${running} of ${places} threads are running. ` : ""}It starts by itself when{" "}
        {isFull ? "one of them" : "another one"} is done.
      </p>
    </>
  );
}

function Stuck({ thread }: { thread: Thread }) {
  // One sentence of lazyass itself, sometimes with a second one.
  const [, first = "", rest = ""] = /^(.*?\.(?=\s|$))\s*(.*)$/s.exec(thread.reason ?? "It is stuck.") ?? [];
  const isSaved = isWebAddress(thread.prUrl);
  const stands = [
    thread.tasks.length ? doneOf(thread, "is", "are") : "",
    isSaved ? "saved as a draft pull request" : "",
  ]
    .filter(Boolean)
    .join(" and ");
  return (
    <>
      <Led>{first}</Led>
      <Markdown>{rest}</Markdown>
      {thread.notes.length ? (
        <Markdown>
          {thread.notes.length > 1
            ? ["**Notes:**", ...thread.notes.map((note) => `- ${note}`)].join("\n")
            : `**Notes:** ${thread.notes[0]}`}
        </Markdown>
      ) : null}
      {stands ? (
        <p>
          <span className="strong">Where it stands:</span> {stands}.
        </p>
      ) : null}
      <PullRequest url={thread.prUrl} kind="secondary">
        Open the draft
      </PullRequest>
    </>
  );
}

function Done({ thread }: { thread: Thread }) {
  const { kind } = stateOf(thread);
  const isOpen = thread.pullRequest === "open";
  return (
    <>
      <Led>{thread.goal ?? "The work is done"}</Led>
      {thread.pullRequest === "closed" ? <p>Its pull request was closed without merging.</p> : null}
      <PullRequest url={thread.prUrl} kind={isOpen ? "primary" : "secondary"}>
        Open pull request
      </PullRequest>
      {kind === "ready" && isOpen ? <p className="note muted">Merging is up to you.</p> : null}
    </>
  );
}

/** What the agent that has it says about how it stands. */
function Now({ thread, running }: { thread: Thread; running: number }) {
  const isOver = thread.pullRequest === "merged" || thread.pullRequest === "closed";
  switch (thread.status) {
    case "waiting":
      return (
        <>
          <Led>{thread.question?.text ?? "I have a question"}</Led>
          {thread.question?.why ? <Markdown>{thread.question.why}</Markdown> : null}
        </>
      );
    case "running":
      if (!thread.limitUntil) return <Working thread={thread} />;
      return (
        <>
          <Lead>Waiting until {timeOf(thread.limitUntil)}</Lead>
          <p>The usage limit of Claude is reached. The work goes on by itself after that.</p>
          <Tasks tasks={thread.tasks} />
        </>
      );
    case "queued":
      return <Queued running={running} />;
    case "paused":
      return (
        <>
          <Lead>Paused by you</Lead>
          <Tasks tasks={thread.tasks} />
        </>
      );
    case "stopped":
      return (
        <>
          <Lead>This stopped unexpectedly</Lead>
          <p>It ended in the middle of a task. What was finished is saved, and it goes on from there.</p>
          <Tasks tasks={thread.tasks} />
        </>
      );
    case "stuck":
      return isOver ? <Done thread={thread} /> : <Stuck thread={thread} />;
    case "done":
      return <Done thread={thread} />;
    case "cancelled":
      return (
        <>
          <Lead>Cancelled by you</Lead>
          <p>
            {thread.tasks.length ? `${doneOf(thread, "was", "were")}. ` : ""}What was done stays on its own branch on
            the computer.
          </p>
        </>
      );
  }
}

function Overlaps({ thread }: { thread: Thread }) {
  if (!thread.overlaps.length) return null;
  const others = new Intl.ListFormat("en-GB").format(thread.overlaps.map((o) => o.thread));
  const isOne = thread.overlaps.length === 1;
  return (
    <p>
      {others} {isOne ? "changes" : "change"} some of the same files.
      {thread.status === "paused" ? ` It is best to wait until ${isOne ? "that is" : "those are"} merged.` : ""}
    </p>
  );
}

export function ThreadScreen({ thread, project, running }: { thread: Thread; project: string; running: number }) {
  const said: { key: string; mine?: string; agent?: Agent; what?: ReactNode }[] = [
    { key: "request", mine: thread.request },
    ...thread.messages.flatMap(({ id, text, reply }) => [
      { key: id, mine: text },
      // A question that is still open is shown below.
      ...(reply === undefined || (thread.status === "waiting" && reply === thread.question?.text)
        ? []
        : [{ key: `${id} reply`, agent: "dispatcher" as const, what: <Markdown>{reply}</Markdown> }]),
    ]),
    {
      key: "now",
      agent: agentOf(thread),
      what: (
        <>
          <Now thread={thread} running={running} />
          <Overlaps thread={thread} />
        </>
      ),
    },
  ];
  return (
    <main>
      <title>{`${thread.title} · ${project}`}</title>
      <div className="talk">
        <div className="top">
          <div className="head">
            <span className="back narrow-only">
              <a className="icon-btn plain" href={projectPath(thread.projectId)} aria-label="Back">
                <Icon name="back" size={24} />
              </a>
            </span>
            <h1 className="title">{thread.title}</h1>
          </div>
          <div className="under">
            <span className="muted narrow-only">{project}</span>
            <Chip {...stateOf(thread)} />
          </div>
        </div>
        <Offline />
        <div className="stack msgs">
          {said.map(({ key, mine, agent, what }, i) =>
            agent ? (
              <Says key={key} agent={agent} isFirst={said.findIndex((s) => s.agent === agent) === i}>
                {what}
              </Says>
            ) : (
              <Mine key={key}>{mine ?? ""}</Mine>
            ),
          )}
        </div>
      </div>
    </main>
  );
}
