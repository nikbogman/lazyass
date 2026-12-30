// What came out of a thread: what was tried and decided, the screenshots, the documents, and what it used.
import type { Thread } from "../../factory/src/api/types.ts";
import { documentPath, replaceWith, shotPath, uncover } from "./address.ts";
import { Icon } from "./icon.tsx";
import { Markdown } from "./markdown.tsx";
import { Modal } from "./parts.tsx";

/** Behind its label if it is one, and as a list if there are more. */
export function Listed({ label, items }: { label: string; items: string[] }) {
  if (!items.length) return null;
  const [first] = items;
  return (
    <Markdown>
      {items.length > 1 ? [`**${label}:**`, ...items.map((item) => `- ${item}`)].join("\n") : `**${label}:** ${first}`}
    </Markdown>
  );
}

/** The Verifier names its pictures for people: film-page.png. */
function nameOf(file: string): string {
  const words = file.replace(/\.png$/, "").replace(/[-_]+/g, " ");
  return words.slice(0, 1).toUpperCase() + words.slice(1);
}
/** A new check in the app may give a picture the same name. */
const pictureOf = (thread: Thread, file: string) =>
  `/v1/threads/${encodeURIComponent(thread.name)}/screenshots/${encodeURIComponent(file)}?at=${thread.updatedAt}`;

const Shots = ({ thread }: { thread: Thread }) =>
  thread.screenshots.length ? (
    <div className="shots">
      {thread.screenshots.map((file) => (
        <a
          key={file}
          className="shot"
          href={shotPath(file)}
          aria-haspopup="dialog"
          aria-label={`Open screenshot: ${nameOf(file)}`}
        >
          <img src={pictureOf(thread, file)} alt="" />
          <span className="note muted">{nameOf(file)}</span>
        </a>
      ))}
    </div>
  ) : null;

export const Tried = ({ thread }: { thread: Thread }) => (
  <>
    <Listed label="Tried in the app" items={thread.tried} />
    <Shots thread={thread} />
  </>
);

/** What was tried may still be of the work before the last change. Then it is shown there. */
export const Results = ({ thread }: { thread: Thread }) => (
  <>
    {thread.messages.some((m) => m.result?.isLatest) ? null : <Tried thread={thread} />}
    <Listed label="Decided for you" items={thread.assumptions} />
  </>
);

/** One screenshot over the whole page. */
export function Viewer({ thread, file, path }: { thread: Thread; file: string; path: string }) {
  const { screenshots } = thread;
  const at = screenshots.indexOf(file);
  const step = (label: string, icon: "back" | "next", to: string | undefined) => (
    <button
      type="button"
      className="icon-btn"
      aria-label={label}
      aria-disabled={to === undefined}
      onClick={() => (to === undefined ? undefined : replaceWith(shotPath(to)))}
    >
      <Icon name={icon} size={24} />
    </button>
  );
  return (
    <Modal
      className="viewer"
      label={`Screenshot: ${nameOf(file)}`}
      focus=".head .icon-btn"
      onClose={() => uncover(path)}
    >
      <div className="head">
        <span className="strong">{nameOf(file)}</span>
        <span className="note" role="status">
          {`${at + 1} of ${screenshots.length}`}
        </span>
        <button type="button" className="icon-btn" aria-label="Close" onClick={() => uncover(path)}>
          <Icon name="close" size={24} />
        </button>
      </div>
      <div className="big">
        <img key={file} src={pictureOf(thread, file)} alt={nameOf(file)} />
      </div>
      <div className="nav">
        {step("Previous", "back", screenshots[at - 1])}
        {step("Next", "next", screenshots[at + 1])}
      </div>
    </Modal>
  );
}

const DOCUMENTS = new Map([
  ["spec.md", "What will be built"],
  ["plan.md", "Plan"],
  ["cause.md", "The cause"],
  ["removals.md", "What can go"],
  ["findings.md", "Review"],
]);
export const titleOf = (file: string) => DOCUMENTS.get(file) ?? file;

function timeUsed(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "less than a minute";
  const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
  return [hours ? `${hours} h` : "", rest ? `${rest} min` : ""].filter(Boolean).join(" ");
}

function Used({ runs }: { runs: Thread["runs"] }) {
  if (!runs.length) return null;
  const known = runs.flatMap((r) => r.costUsd ?? []);
  const cost = known.reduce((sum, one) => sum + one, 0).toFixed(2);
  const time = timeUsed(runs.reduce((sum, r) => sum + r.ms, 0));
  return (
    <dl>
      <div className="detail">
        <dt>Used</dt>
        <dd className="val">
          {runs.length} agent {runs.length === 1 ? "run" : "runs"}, {time}
        </dd>
        {known.length ? (
          <dd className="full">
            {known.length < runs.length ? "At least " : ""}${cost} at API prices. With a subscription you pay nothing
            extra.
          </dd>
        ) : null}
      </div>
    </dl>
  );
}

export const Papers = ({ thread, isOpen = false }: { thread: Thread; isOpen?: boolean }) =>
  thread.documents.length || thread.runs.length ? (
    <details className="fold" open={isOpen}>
      <summary>
        <Icon name="down" />
        Documents and cost
      </summary>
      <div>
        <div className="stack-s">
          {thread.documents.map((file) => (
            <a key={file} className="picker" href={documentPath(thread.name, file)}>
              <span className="strong">{titleOf(file)}</span>
              <span className="val">
                <Icon name="next" />
              </span>
            </a>
          ))}
        </div>
        <Used runs={thread.runs} />
      </div>
    </details>
  ) : null;
