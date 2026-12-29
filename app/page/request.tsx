// A new request: what the user wants, and how it should be done if they care.
import { type ReactNode, type SubmitEvent, useEffect, useLayoutEffect, useRef, useState } from "react";

import { projectPath, replaceWith, threadPath } from "./address.ts";
import { Icon } from "./icon.tsx";
import { useLive } from "./live.ts";
import { Notice, Offline } from "./parts.tsx";
import { type Failure, wordsFor } from "./send.ts";
import { BLANK, type Draft, draftKey, drop, isDraft, start, useStarts } from "./starts.ts";
import { useStored } from "./storage.ts";
import { type ProjectView, stateOf } from "./view.ts";

const KINDS = new Map([
  ["quick", ["Quick", "Small change, no review"]],
  ["bugfix", ["Fix", "Finds the cause, adds a test"]],
  ["cleanup", ["Clean up", "Removes unused code"]],
  ["feature", ["Feature", "Planned and reviewed"]],
]);
const capital = (word: string) => word.slice(0, 1).toUpperCase() + word.slice(1);

function Kind(props: { name: string; about?: string; isOn: boolean; onPick: () => void }) {
  return (
    <label className={`option${props.isOn ? " is-selected" : ""}`}>
      <input type="radio" className="sr" name="kind" checked={props.isOn} onChange={props.onPick} />
      <span className="txt">
        <span className="name">{props.name}</span>
        {props.about ? <span className="sub">{props.about}</span> : null}
      </span>
      {props.isOn ? <Icon name="check" /> : null}
    </label>
  );
}

/** The browser's own list lies over it, and can't be seen itself. */
const Picker = (props: {
  label: string;
  value: string;
  shown: string;
  onPick: (v: string) => void;
  children: ReactNode;
}) => (
  <div className="picker">
    <span className="strong" aria-hidden="true">
      {props.label}
    </span>
    <span className="val" aria-hidden="true">
      <span className="name">{props.shown}</span>
      <Icon name="down" />
    </span>
    <select aria-label={props.label} value={props.value} onChange={(e) => props.onPick(e.target.value)}>
      {props.children}
    </select>
  </div>
);

const inShort = (text: string) => (text.length > 40 ? `“${text.slice(0, 40).trim()}…”` : `“${text}”`);

export function RequestScreen({ project, running }: { project: ProjectView; running: number }) {
  const { info } = useLive();
  const [draft, setDraft] = useStored(draftKey(project.id), isDraft, BLANK);
  /** What this screen is starting. It stays in sight until its thread is there. */
  const [starting, setStarting] = useState<Draft>();
  const [why, setWhy] = useState<Failure>();
  const [isWide] = useState(() => matchMedia("(min-width: 901px)").matches);
  const hasOptions = ({ recipe, level, from }: Draft) => !!(recipe ?? level ?? from);
  const [hadOptions, setHadOptions] = useState(() => hasOptions(draft));
  const field = useRef<HTMLTextAreaElement>(null);
  const isHere = useRef(true);
  useEffect(() => () => void (isHere.current = false), []);
  const shown = starting ?? draft;
  const change = (part: Partial<Draft>) => {
    if (!starting) setDraft({ ...draft, ...part, id: crypto.randomUUID() });
  };

  const starts = useStarts(project.id);
  const failed = starts.find((one) => one.why);
  const pending = starting ? undefined : starts.find((one) => !one.why);
  // One that could not be started comes back into the field, but never over what is there.
  useLayoutEffect(() => {
    if (!failed || starting || draft.request.trim()) return;
    setDraft(failed.draft);
    setHadOptions(hasOptions(failed.draft));
    setWhy(failed.why);
    drop(failed.id);
  }, [failed, starting, draft.request, setDraft]);

  const under = project.threads.filter((t) => stateOf(t).group !== "Finished");
  const from = project.threads.find((t) => t.name === shown.from)?.title ?? shown.from;
  // Chosen before it ended. Left out without a word, the request would be another one, and could start twice.
  const hasEnded = shown.from !== undefined && !under.some((t) => t.name === shown.from);
  // The weakest is what an agent has without a level.
  const levels = info?.levels.slice(1) ?? [];
  const isBlank = !shown.request.trim();

  async function begin() {
    if (starting) return;
    if (isBlank) return field.current?.focus();
    const { recipe, level, from } = draft;
    setStarting(draft);
    setWhy(undefined);
    const going = start(draft, { project: project.id, request: draft.request.trim(), recipe, level, from });
    setDraft(BLANK);
    const answer = await going;
    if (!answer.isDone) setStarting(undefined);
    // The user may have gone on to another screen, or to the next request.
    else if (isHere.current) replaceWith(threadPath(answer.name));
  }
  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    void begin();
  };

  const buildOnNothing = () => {
    change({ from: undefined });
    if (why?.code === "not_allowed") setWhy(undefined); // that was why
    field.current?.focus();
  };

  const places = info?.threads;
  return (
    <main>
      <title>{`New request · ${project.name}`}</title>
      <form className="talk request" onSubmit={submit}>
        <div className="top">
          <div className="head">
            <span className="back narrow-only">
              <a className="icon-btn plain" href={projectPath(project.id)} aria-label="Back">
                <Icon name="back" size={24} />
              </a>
            </span>
            <h1 className="title">New request</h1>
          </div>
          <div className="under narrow-only">
            <span className="muted">{project.name}</span>
          </div>
        </div>
        <Offline />
        <div className="stack-s">
          <div>
            <label className="label" htmlFor="want">
              What do you want?
            </label>
            <textarea
              ref={field}
              className="area"
              id="want"
              rows={isWide ? 3 : 5}
              placeholder="For example: add a button that copies the link"
              value={shown.request}
              readOnly={!!starting}
              onChange={(e) => change({ request: e.target.value })}
            />
          </div>
          <details className="fold" open={isWide || hadOptions}>
            <summary>
              <Icon name="down" />
              More options
            </summary>
            <div>
              <div className="stack">
                <section>
                  <h2 className="label" id="kind">
                    Kind of work
                  </h2>
                  <div className="kinds" role="radiogroup" aria-labelledby="kind">
                    <Kind
                      name="Decide for me"
                      about="Picks one of these after reading it"
                      isOn={shown.recipe === undefined}
                      onPick={() => change({ recipe: undefined })}
                    />
                    {info?.recipes.map((recipe) => {
                      const [name = capital(recipe), about] = KINDS.get(recipe) ?? [];
                      const isOn = shown.recipe === recipe;
                      return <Kind key={recipe} {...{ name, about, isOn }} onPick={() => change({ recipe })} />;
                    })}
                  </div>
                </section>
                <section className="setting">
                  <div>
                    <h2 className="body strong">Model level</h2>
                    <p className="note muted">
                      Usual is the level of {project.name}. It can't be changed after the start.
                    </p>
                  </div>
                  <div className="seg" role="group" aria-label="Model level">
                    {[undefined, ...levels].map((level) => (
                      <button
                        key={level ?? ""}
                        type="button"
                        aria-pressed={shown.level === level}
                        onClick={() => change({ level })}
                      >
                        {level === undefined ? "Usual" : capital(level)}
                      </button>
                    ))}
                  </div>
                </section>
                <Picker
                  label="Builds on"
                  value={shown.from ?? ""}
                  shown={from ?? "Nothing"}
                  onPick={(name) => change({ from: name || undefined })}
                >
                  <option value="">Nothing</option>
                  {hasEnded ? <option value={shown.from}>{from}</option> : null}
                  {under.map((t) => (
                    <option key={t.name} value={t.name}>
                      {t.title}
                    </option>
                  ))}
                </Picker>
              </div>
            </div>
          </details>
        </div>
        <div className="foot stack-s">
          {pending ? (
            <p className="note muted" role="status">
              {`Starting ${inShort(pending.draft.request)}`}
            </p>
          ) : null}
          {failed?.why ? (
            <Notice>
              {`${inShort(failed.draft.request)}: ${wordsFor("start", failed.why)} It comes back here after this one.`}
            </Notice>
          ) : null}
          {why ? <Notice>{wordsFor("start", why)}</Notice> : null}
          {hasEnded && !starting ? (
            <Notice again={{ label: "Build on nothing", onClick: buildOnNothing }}>
              {`This builds on ${from}, which has ended.`}
            </Notice>
          ) : null}
          <div>
            <button type="submit" className="btn btn-primary" aria-disabled={isBlank || !!starting}>
              {starting ? "Starting" : "Start"}
            </button>
          </div>
          {why || places === undefined ? null : (
            <p className="note muted">
              {running} of {places} threads {running === 1 ? "is" : "are"} running, so this one{" "}
              {running < places ? "starts right away" : "waits its turn"}.
            </p>
          )}
        </div>
      </form>
    </main>
  );
}
