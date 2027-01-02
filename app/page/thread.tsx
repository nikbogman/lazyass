// An opened thread: what the user asked, what was said since, and how it stands now.
import { Fragment, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { Question, Thread, ThreadAction } from "../../factory/src/api/types.ts";
import { isText, maybe, shape } from "../../factory/src/guards.ts";
import { newPath, projectPath, threadPath } from "./address.ts";
import { Icon, type IconName, More } from "./icon.tsx";
import { useLive } from "./live.ts";
import { isWebAddress, Led, Markdown } from "./markdown.tsx";
import { clearArrived, type Outgoing, remove, send, sendAgain, useOutbox } from "./outbox.ts";
import { Chip, Composer, Mine, Modal, NewRequest, Notice, Offline, Says, Tasks } from "./parts.tsx";
import { Listed, Papers, Results, Tried, Viewer } from "./results.tsx";
import { canTryAgain, type Failure, post, wordsFor } from "./send.ts";
import { BLANK, draftKey, isDraft as isRequest } from "./starts.ts";
import { store, stored, useStored } from "./storage.ts";
import { type Agent, agentOf, isOver, isReading, labelsOf, stateOf, taskNow, timeOf } from "./view.ts";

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

/** What the agent does right now. The time counts here. A screen reader isn't told of it: it changes all the time. */
function Live({ text, since }: NonNullable<Thread["live"]>) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  const time = seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
  return (
    <div className="live">
      <Markdown>{text}</Markdown>
      <span className="note muted">{time}</span>
    </div>
  );
}

function Working({ thread }: { thread: Thread }) {
  if (thread.agent === "dispatcher" && thread.step === "dispatch")
    return (
      <>
        <Lead>I'm working out who should take this</Lead>
        {thread.live ? <Live {...thread.live} /> : null}
        <p>You don't need to do anything. If something is unclear, I ask here.</p>
      </>
    );
  const now = taskNow(thread);
  const isReviewed = thread.agent === "builder" && thread.recipe !== undefined && thread.recipe !== "quick";
  return (
    <>
      <Lead>
        {now ? `Building task ${now} of ${thread.tasks.length}` : stateOf({ ...thread, question: undefined }).text}
      </Lead>
      {thread.live ? <Live {...thread.live} /> : null}
      {isReading(thread) ? null : <Tasks tasks={thread.tasks} now={now} />}
      <p>
        {thread.question ? "I go on while you answer." : "Nothing needed from you."}
        {isReviewed ? " The Reviewer looks at it when I'm done." : ""}
      </p>
    </>
  );
}

function Queued({ running }: { running: number }) {
  const places = useLive().info?.threads;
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
  const isDraft = isWebAddress(thread.prUrl) && !thread.isLeftOut && !thread.isNoDraft;
  const stands = [
    thread.tasks.length ? doneOf(thread, "is", "are") : "",
    isDraft ? "saved as a draft pull request" : "",
  ]
    .filter(Boolean)
    .join(" and ");
  return (
    <>
      <Led>{first}</Led>
      <Markdown>{rest}</Markdown>
      <Listed label="Notes" items={thread.notes} />
      {stands ? (
        <p>
          <span className="strong">Where it stands:</span> {stands}.
        </p>
      ) : null}
      <Results thread={thread} />
      <PullRequest url={thread.prUrl} kind="secondary">
        {isDraft ? "Open the draft" : "Open pull request"}
      </PullRequest>
      <Papers thread={thread} />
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
      <Results thread={thread} />
      <PullRequest url={thread.prUrl} kind={isOpen ? "primary" : "secondary"}>
        Open pull request
      </PullRequest>
      {kind === "ready" && isOpen ? <p className="note muted">Merging is up to you.</p> : null}
      <Papers thread={thread} isOpen={isMerged(thread)} />
    </>
  );
}

/** The answers to tap. The one that was tapped stands in the text field, and is sent from there. */
function Choices({ options, writing }: { options: Question["options"]; writing: Writing }) {
  if (!options.length || writing.hasAnswered) return null;
  return (
    <div className="stack-s" role="group" aria-label="Answers">
      <p className="note hint">
        What I recommend is first, in <b>purple</b>.
      </p>
      {options.map(({ label, effect, example }, i) => {
        const isOn = !writing.isLate && writing.choice === label;
        return (
          <button
            key={label}
            type="button"
            className={`option${i ? "" : " is-recommended"}${isOn ? " is-selected" : ""}`}
            aria-pressed={isOn}
            onClick={() => writing.choose(isOn ? undefined : label)}
          >
            <span className="txt">
              <span className="name">
                {label}
                {i ? null : <span className="sr"> (recommended)</span>}
              </span>{" "}
              <span className="sub">{effect}</span>
              {example === undefined ? null : <span className="sub"> For example: {example}</span>}
            </span>
            {isOn ? <Icon name="check" /> : null}
          </button>
        );
      })}
    </div>
  );
}

function Asked({ question, writing }: { question: Thread["question"]; writing: Writing }) {
  return (
    <>
      <Led>{question?.text ?? "I have a question"}</Led>
      {question?.why ? <Markdown>{question.why}</Markdown> : null}
      <Choices options={question?.options ?? []} writing={writing} />
    </>
  );
}

/** What the agent that has it says about how it stands. */
function Now({ thread, running, writing }: { thread: Thread; running: number; writing: Writing }) {
  switch (thread.status) {
    case "waiting":
      return <Asked question={thread.question} writing={writing} />;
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
      return isOver(thread) && !thread.isLeftOut ? <Done thread={thread} /> : <Stuck thread={thread} />;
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
          <Papers thread={thread} />
        </>
      );
  }
}

function Overlaps({ thread }: { thread: Thread }) {
  const { threads } = useLive();
  if (!thread.overlaps.length) return null;
  const labels = labelsOf([...(threads?.values() ?? [])].filter((t) => t.projectId === thread.projectId));
  const others = new Intl.ListFormat("en-GB").formatToParts(thread.overlaps.map((o) => o.thread));
  const isOne = thread.overlaps.length === 1;
  return (
    <p>
      {others.map(({ type, value }, i) =>
        type === "element" ? (
          <a key={i} href={threadPath(value)}>
            {labels.get(value) ?? value}
          </a>
        ) : (
          value
        ),
      )}{" "}
      {isOne ? "changes" : "change"} some of the same files.
      {thread.status === "paused" ? ` It is best to wait until ${isOne ? "that is" : "those are"} merged.` : ""}
    </p>
  );
}

type Control = Exclude<ThreadAction, "message">;
const DOING: Record<Control, string> = {
  pause: "Pausing",
  resume: "Resuming",
  update: "Looking for what is new on main",
  cancel: "Cancelling",
};

/** Does one thing at a time to the thread, and knows how the last one went. */
function useControl(thread: Thread) {
  const [doing, setDoing] = useState<Control>();
  const [failed, setFailed] = useState<{ control: Control; why: Failure }>();
  const [note, setNote] = useState<string>();
  async function run(control: Control) {
    if (doing) return;
    setDoing(control);
    setFailed(undefined);
    setNote(undefined);
    const answer = await post(`/${encodeURIComponent(thread.name)}/${control}`, {}, thread.name);
    setDoing(undefined);
    if (answer.isDone) setNote(answer.note);
    else setFailed({ control, why: answer.why });
  }
  // What can't be done now anymore is no problem anymore either.
  return { run, doing, note, failed: failed && thread.actions.includes(failed.control) ? failed : undefined };
}
type Controls = ReturnType<typeof useControl>;

/** A merged thread needs nothing anymore. */
const isMerged = (thread: Thread) => thread.pullRequest === "merged";
const canCancel = (thread: Thread) => thread.actions.includes("cancel") && !isMerged(thread);

/** A paused thread says so in the conversation, and has its button there. One that is still pausing has it in the menu. */
const resumesInMenu = (thread: Thread) => thread.status === "running";

function Menu({ thread, controls, onCancel }: { thread: Thread; controls: Controls; onCancel: () => void }) {
  const menu = useRef<HTMLDetailsElement>(null);
  const close = () => {
    if (!menu.current?.open) return;
    menu.current.open = false;
    menu.current.querySelector("summary")?.focus();
  };
  useEffect(() => {
    const closeOutside = ({ target }: Event) => {
      if (menu.current?.open && !(target instanceof Node && menu.current.contains(target))) menu.current.open = false;
    };
    // `focusin`: it was left with the Tab key.
    for (const event of ["pointerdown", "focusin"]) document.addEventListener(event, closeOutside);
    return () => {
      for (const event of ["pointerdown", "focusin"]) document.removeEventListener(event, closeOutside);
    };
  }, []);

  const items: [Control, string, IconName][] = [
    ["pause", "Pause", "pause"],
    ["resume", "Resume", "play"],
    ["update", "Update from main", "work"],
    ["cancel", "Cancel thread", "cancel"],
  ];
  const shown = items.filter(
    ([control]) => thread.actions.includes(control) && (control !== "resume" || resumesInMenu(thread)),
  );
  // Else another action could come under the finger.
  const now = shown.map(([control]) => control).join();
  useLayoutEffect(close, [now]);
  if (!shown.length || isMerged(thread)) return null;
  return (
    <details
      ref={menu}
      className="menu"
      onKeyDown={(e) => {
        if (e.key === "Escape") close();
      }}
    >
      <summary className="icon-btn" aria-label="More">
        <More />
      </summary>
      <div className="items">
        {shown.map(([control, label, icon]) => (
          <button
            key={control}
            type="button"
            className={`btn btn-${control === "cancel" ? "destructive" : "tertiary"}`}
            aria-disabled={controls.doing !== undefined}
            onClick={() => {
              if (controls.doing) return;
              close(); // first, so that the question gives the focus back to the menu
              if (control === "cancel") onCancel();
              else void controls.run(control);
            }}
          >
            <Icon name={icon} />
            {label}
          </button>
        ))}
      </div>
    </details>
  );
}

function AskBeforeCancel(props: { thread: Thread; onCancel: () => void; onClose: () => void }) {
  const { thread, onCancel, onClose } = props;
  const isLive = thread.status !== "done" && thread.status !== "stuck";
  const closes = thread.prUrl !== undefined && thread.pullRequest !== "closed";
  return (
    <Modal className="ask" label={`Cancel ${thread.title}?`} focus=".btn-secondary" onClose={onClose}>
      <h2 className="heading">Cancel {thread.title}?</h2>
      <p>
        {isLive ? "The work stops now, and you can't resume it." : "You can't go on with it after this."}
        {closes ? " It also closes its pull request." : ""} What is done so far stays on its own branch.
      </p>
      <div className="stack-s">
        <button
          type="button"
          className="btn btn-destructive btn-wide"
          onClick={() => {
            onClose();
            onCancel();
          }}
        >
          <Icon name="cancel" />
          Cancel thread
        </button>
        <button type="button" className="btn btn-secondary btn-wide" onClick={onClose}>
          Keep it
        </button>
      </div>
    </Modal>
  );
}

function fieldLabel(thread: Thread, hasChoice: boolean): string {
  if (hasChoice) return "Add a note, if you like";
  if (thread.status === "waiting" || openQuestion(thread))
    return thread.question?.options.length ? "Or type your own answer" : "Type your answer";
  if (thread.status === "paused") return "Add something for later";
  if (thread.status === "stuck") return "Tell it how to go on";
  const hasBegun = thread.runs.length > 0 && thread.step !== "dispatch";
  return hasBegun ? "Ask for a change" : "Add something to your request";
}

function whyNoField(thread: Thread): string {
  if (thread.status === "cancelled") return "To try again, start a new thread.";
  if (thread.pullRequest === "merged") return "This is merged, so a change is a new thread.";
  if (thread.pullRequest === "closed") return "This is closed, so a change is a new request.";
  if (thread.actions.includes("resume")) return "This is stuck. Once it goes on, you can ask for a change here.";
  return "Its working copy is gone, so a change is a new request.";
}

/** The question that can be answered now: a cancelled thread shows one that can't be. */
const openQuestion = (thread: Thread) => (thread.status === "cancelled" ? undefined : thread.question);

/** What stands under the newest message that has no reply yet. */
function whenRead(thread: Thread): string | undefined {
  if (thread.unread)
    return thread.status === "cancelled"
      ? "Not read: this thread was cancelled."
      : "Not read: the Dispatcher failed. This is read when the thread goes on.";
  if (thread.status !== "running" && !thread.isBeingRead)
    return thread.actions.includes("resume") ? "This is read once you resume." : undefined;
  if (thread.readsAt) return `The usage limit of Claude is reached. This is read at ${timeOf(thread.readsAt)}.`;
  if (isReading(thread)) return;
  // The first spec is being written, and a message is read with it.
  return thread.step === "dispatch" ? "This is read once the first spec is written." : "Reading this now.";
}

/** It takes messages again once it goes on. */
const canGoOn = (thread: Thread) => thread.actions.includes("resume") && !isOver(thread);

/** For a message it can't take now. */
function notTaken(thread: Thread): string {
  return canGoOn(thread) ? "Not sent: this thread is stuck. Resume it first." : "Not sent: this thread has ended.";
}

/**
 * `id`: a new one with each change, and the one it is sent with. `question`: the one that was open when the user began to
 * type or tapped an answer, so this is meant to answer it. `choice`: the answer that was tapped. `text` is a note to it then.
 */
type Draft = { id: string; text: string; question?: string; choice?: string };
const isDraft = shape<Draft>({ id: isText, text: isText, question: maybe(isText), choice: maybe(isText) });
const NOTHING: Draft = { id: "", text: "" };

const isTooLongNow = ({ progress: p }: Outgoing) => p.state === "failed" && p.why?.code === "too_long";

/** GitHub or git was asked about finished or stuck work, and it can't take a change. */
const isRefused = (thread: Thread, { progress: p }: Outgoing) =>
  (thread.status === "done" || thread.status === "stuck") &&
  !canGoOn(thread) &&
  p.state === "failed" &&
  p.why?.code === "not_allowed";

/** Another question may ask the same, with other answers. */
const keyOf = ({ text, why, options }: Question) => (options.length ? JSON.stringify([text, why, options]) : text);

/** What the user is writing to the thread, and what became of it while they did. */
function useWriting(thread: Thread) {
  const [draft, setDraft] = useStored(`draft:${thread.name}`, isDraft, NOTHING);
  const clear = () => setDraft(NOTHING);
  const outbox = useOutbox(thread);
  const [problem, setProblem] = useState<Failure>();
  const canSend = thread.actions.includes("message");
  const words = [draft.choice, draft.text.trim()].filter(Boolean).join("\n");
  const isBlank = !words;

  /** One that was too long goes back into the field, to be made shorter, and so does one that was refused. */
  const takeBack = (message: Outgoing) => {
    const { id, text, choice, question } = message;
    // An answer that was tapped is tapped again, with its note.
    setDraft(choice === undefined ? { id, text } : { id, text: text.slice(choice.length + 1), choice, question });
    setProblem(message.progress.state === "failed" ? message.progress.why : undefined);
    remove([message]);
  };
  // Not whenever the field is empty: a key that is held down would delete it. Once the thread has ended there is no field
  // to type in, and the text must be there for a new request.
  const tooLong = outbox.find(isTooLongNow);
  const leftOver = !canSend && isBlank ? tooLong?.id : undefined;
  useLayoutEffect(() => {
    if (tooLong && isBlank) takeBack(tooLong);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- only when the screen opens, or the thread has ended
  }, [leftOver]);

  const refused = outbox.find((message) => isRefused(thread, message));
  useLayoutEffect(() => {
    if (refused && isBlank) takeBack(refused);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- once, and not when the user empties the field
  }, [refused?.id]);

  // The text of a thread that has ended goes along to a new request, unless something is in there already. One that can be
  // resumed keeps it.
  const isLeftOver = !canSend && !isBlank;
  const request = isLeftOver && !canGoOn(thread) ? (stored(draftKey(thread.projectId), isRequest) ?? BLANK) : undefined;
  const goesAlong = window.navigation && request && !request.request.trim();
  useEffect(() => {
    if (!goesAlong) return;
    const takeAlong = ({ destination }: NavigateEvent) => {
      if (new URL(destination.url).pathname !== newPath(thread.projectId)) return;
      if (store(draftKey(thread.projectId), { ...request, id: draft.id, request: words })) setDraft(NOTHING);
    };
    window.navigation?.addEventListener("navigate", takeAlong);
    return () => window.navigation?.removeEventListener("navigate", takeAlong);
  });

  const open = openQuestion(thread);
  const asked = open ? keyOf(open) : undefined;
  // Then the user has answered, and what comes next is something else.
  const hasAnswered = outbox.length > 0 || thread.messages.some((m) => m.reply === undefined);
  const type = (text: string) => {
    setProblem(undefined);
    const { choice } = draft;
    const question = draft.text || choice ? draft.question : hasAnswered ? undefined : asked;
    setDraft(text || choice ? { id: crypto.randomUUID(), text, question, choice } : NOTHING);
  };
  /** Without an answer it takes back the one that was tapped. What was typed stays. */
  const choose = (choice?: string) => {
    setProblem(undefined);
    const { text } = draft;
    const question = choice ? asked : draft.question;
    setDraft(text || choice ? { id: crypto.randomUUID(), text, question, choice } : NOTHING);
  };
  const sendNow = () => {
    setProblem(undefined);
    const { id, choice, question } = draft;
    send(thread.name, { id, text: words, choice, question });
    clear();
  };
  return {
    text: draft.text,
    choice: draft.choice,
    words,
    hasAnswered,
    outbox,
    canSend,
    isLeftOver,
    goesAlong,
    problem,
    isLate: !isBlank && draft.question !== undefined && draft.question !== asked,
    takeBack: canSend && isBlank ? takeBack : undefined,
    clear,
    type,
    choose,
    send: sendNow,
  };
}
type Writing = ReturnType<typeof useWriting>;

const focusField = () => document.querySelector<HTMLElement>(".composer input")?.focus();

function Foot({ thread, controls, writing }: { thread: Thread; controls: Controls; writing: Writing }) {
  const { failed, note, doing, run } = controls;
  const anyway = useRef<HTMLButtonElement>(null);
  const dropChoice = () => {
    writing.choose();
    focusField();
  };
  return (
    <div className="foot stack-s">
      {doing ? (
        <p className="note muted" role="status">
          {DOING[doing]}
        </p>
      ) : null}
      {note ? <Notice>{note}</Notice> : null}
      {failed ? (
        <Notice
          again={canTryAgain(failed.why) ? { label: "Try again", onClick: () => void run(failed.control) } : undefined}
        >
          {wordsFor(failed.control, failed.why)}
        </Notice>
      ) : null}
      {writing.canSend ? (
        <>
          {writing.problem ? <Notice>{wordsFor("message", writing.problem)}</Notice> : null}
          {writing.isLate ? (
            <Notice
              again={{ label: "Send anyway", onClick: writing.send, ref: anyway }}
              onRemove={writing.choice === undefined ? undefined : dropChoice}
            >
              {openQuestion(thread)
                ? "There is another question now."
                : "The question was answered already. This would ask for a change."}
            </Notice>
          ) : null}
          <Composer
            label={fieldLabel(thread, writing.choice !== undefined)}
            text={writing.text}
            choice={writing.choice}
            onType={writing.type}
            onSend={() => (writing.isLate ? anyway.current?.focus() : writing.send())}
          />
        </>
      ) : (
        <>
          <NewRequest project={thread.projectId} kind="secondary" />
          <p className="note muted">{whyNoField(thread)}</p>
        </>
      )}
    </div>
  );
}

/** It may be far too long, and drawing a million letters stops the page for seconds. */
const Unsent = ({ text }: { text: string }) =>
  text.length > 5000 ? (
    <>
      <Mine>{`${text.slice(0, 5000)}…`}</Mine>
      <p className="note muted">Only the beginning is shown. All of it is kept.</p>
    </>
  ) : (
    <Mine>{text}</Mine>
  );

/** `why`: missing if nobody knows whether it arrived. No connection has its own message. */
function NotSent(props: { thread: Thread; message: Outgoing; why?: Failure; takeBack?: (one: Outgoing) => void }) {
  const { thread, message, why, takeBack } = props;
  const canSend = thread.actions.includes("message");
  const reason: Failure | undefined = canSend ? why : { code: "not_allowed", message: "" };
  const isFinal = reason && reason.code !== "offline";
  const bringBack = () => {
    takeBack?.(message);
    focusField();
  };
  const again =
    !reason || canTryAgain(reason) || (canSend && reason.code === "not_allowed")
      ? { label: "Send again", onClick: () => sendAgain(message) }
      : reason.code === "too_long" && takeBack
        ? { label: "Bring it back", onClick: bringBack }
        : undefined;
  return (
    <Notice again={again} onRemove={isFinal ? () => remove([message]) : undefined}>
      {!isFinal ? "Not sent" : !canSend ? notTaken(thread) : wordsFor("message", reason)}
    </Notice>
  );
}

/**
 * What has the focus may go away, as a button does once it did its work. Then the focus goes to what took the place of
 * the text field, or to the heading, and not to nowhere.
 */
function useKeptFocus() {
  const had = document.activeElement;
  useLayoutEffect(() => {
    if (!had || had.isConnected || document.activeElement !== document.body) return;
    const instead = had.closest(".composer") ? document.querySelector<HTMLElement>(".foot > a") : null;
    if (instead) return instead.focus();
    const heading = document.querySelector<HTMLElement>("main h1");
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  });
}

export function ThreadScreen(props: {
  thread: Thread;
  project: string;
  running: number;
  /** The screenshot that is open. */
  shot?: string;
  path: string;
}) {
  const { thread, project, running, shot, path } = props;
  useKeptFocus();
  const controls = useControl(thread);
  const [isAsking, setAsking] = useState(false);
  // It may have been merged or cancelled meanwhile.
  if (isAsking && !canCancel(thread)) setAsking(false);
  const writing = useWriting(thread);
  const { outbox, isLeftOver } = writing;
  useEffect(() => clearArrived(thread), [thread]);
  // What was just written is at the end.
  const newest = isLeftOver ? "draft" : outbox.at(-1)?.id;
  useEffect(() => {
    if (newest) window.scrollTo({ top: document.documentElement.scrollHeight });
  }, [newest]);

  const isPausing = thread.status === "running" && thread.actions.includes("resume");
  const lastUnread = thread.messages.findLast((m) => m.reply === undefined)?.id;
  const when = whenRead(thread);
  const open = openQuestion(thread);
  /** The question that ended with a message is above it. */
  const asked = ({ id, question }: { id: string; question?: string }) =>
    question === undefined
      ? []
      : [{ key: `${id} question`, agent: "dispatcher" as const, what: <Markdown>{question}</Markdown> }];
  /** So is the finished work that it wants to change. */
  const finished = ({ id, result }: Thread["messages"][number]) =>
    result === undefined
      ? []
      : [
          {
            key: `${id} result`,
            agent: thread.runs.some((r) => r.agent === "verifier") ? ("verifier" as const) : ("builder" as const),
            what: (
              <>
                <Led>{result.goal ?? "The work is done"}</Led>
                {result.isLatest ? <Tried thread={thread} /> : null}
              </>
            ),
          },
        ];
  // Not handled yet, so they come after how it stands, unless that is what is going on.
  const unread = thread.messages.flatMap((message) =>
    message.reply === undefined
      ? [...finished(message), ...asked(message), { key: message.id, mine: message.text }]
      : [],
  );
  const said: { key: string; mine?: string; agent?: Agent; what?: ReactNode }[] = [
    { key: "request", mine: thread.request },
    ...thread.messages.flatMap((message) => {
      const { id, text, reply } = message;
      return reply === undefined
        ? []
        : [
            ...finished(message),
            ...asked(message),
            { key: id, mine: text },
            // A question that is still open is shown below.
            ...(id === open?.message
              ? []
              : [{ key: `${id} reply`, agent: "dispatcher" as const, what: <Markdown>{reply}</Markdown> }]),
          ];
    }),
    ...asked({ id: "last", question: thread.status === "cancelled" ? thread.question?.text : undefined }),
    ...(isReading(thread) ? unread : []),
    {
      key: "now",
      agent: agentOf(thread),
      what: (
        <>
          <Now thread={thread} running={running} writing={writing} />
          <Overlaps thread={thread} />
          {isPausing ? <p>It pauses as soon as this step is done.</p> : null}
          {thread.actions.includes("resume") && !resumesInMenu(thread) ? (
            <button
              type="button"
              className="btn btn-primary"
              aria-disabled={controls.doing !== undefined}
              onClick={() => void controls.run("resume")}
            >
              <Icon name="play" />
              Resume
            </button>
          ) : null}
        </>
      ),
    },
    ...((thread.status === "running" || thread.status === "paused") && open
      ? [{ key: "question", agent: "dispatcher" as const, what: <Asked question={open} writing={writing} /> }]
      : []),
    ...(isReading(thread) ? [] : unread),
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
            <Menu thread={thread} controls={controls} onCancel={() => setAsking(true)} />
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
              <Fragment key={key}>
                <Mine>{mine ?? ""}</Mine>
                {key === lastUnread && when ? <p className="note muted when">{when}</p> : null}
              </Fragment>
            ),
          )}
          {outbox.map((message) => (
            <Fragment key={message.id}>
              <Unsent text={message.text} />
              {message.progress.state === "failed" ? (
                <NotSent {...{ thread, message }} why={message.progress.why} takeBack={writing.takeBack} />
              ) : null}
            </Fragment>
          ))}
          {isLeftOver ? (
            <>
              <Unsent text={writing.words} />
              <Notice onRemove={writing.clear}>
                {notTaken(thread) + (writing.goesAlong ? " New request takes it along." : "")}
              </Notice>
            </>
          ) : null}
        </div>
        <Foot thread={thread} controls={controls} writing={writing} />
      </div>
      {shot !== undefined && thread.screenshots.includes(shot) ? (
        <Viewer thread={thread} file={shot} path={path} />
      ) : null}
      {isAsking && canCancel(thread) ? (
        <AskBeforeCancel
          thread={thread}
          onCancel={() => void controls.run("cancel")}
          onClose={() => setAsking(false)}
        />
      ) : null}
    </main>
  );
}
