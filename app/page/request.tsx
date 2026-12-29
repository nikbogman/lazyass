// A new request: what the user wants, and how it should be done if they care.
import { type ReactNode, type SubmitEvent, useRef, useState } from "react";

import type { StartRequest } from "../../factory/src/api/types.ts";
import { isText, maybe, shape } from "../../factory/src/guards.ts";
import { newPath, projectPath, replaceWith, threadPath } from "./address.ts";
import { Icon } from "./icon.tsx";
import { useLive } from "./live.ts";
import { Notice, Offline } from "./parts.tsx";
import { type Failure, post, wordsFor } from "./send.ts";
import { store, useStored } from "./storage.ts";
import { type ProjectView, stateOf } from "./view.ts";

const KINDS = new Map([
  ["quick", ["Quick", "Small change, no review"]],
  ["bugfix", ["Fix", "Finds the cause, adds a test"]],
  ["cleanup", ["Clean up", "Removes unused code"]],
  ["feature", ["Feature", "Planned and reviewed"]],
]);
const capital = (word: string) => word.slice(0, 1).toUpperCase() + word.slice(1);

/** `sent`: what was sent last. The same again keeps its `id`, so it starts nothing twice. */
type Draft = Pick<StartRequest, "request" | "recipe" | "level" | "from"> & { sent?: { id: string; what: string } };
const isDraft = shape<Draft>({
  request: isText,
  recipe: maybe(isText),
  level: maybe(isText),
  from: maybe(isText),
  sent: maybe(shape({ id: isText, what: isText })),
});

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

export function RequestScreen({ project, running }: { project: ProjectView; running: number }) {
  const { info } = useLive();
  const key = `request:${project.id}`;
  const [draft, setDraft] = useStored<Draft>(key, isDraft, { request: "" });
  const [isStarting, setStarting] = useState(false);
  const [why, setWhy] = useState<Failure>();
  const [isWide] = useState(() => matchMedia("(min-width: 901px)").matches);
  const [hadOptions] = useState(() => !!(draft.recipe ?? draft.level ?? draft.from));
  const field = useRef<HTMLTextAreaElement>(null);
  const change = (part: Partial<Draft>) => setDraft({ ...draft, ...part });

  // A choice from before a reload may be gone by now.
  const under = project.threads.filter((t) => stateOf(t).group !== "Finished");
  const from = under.find((t) => t.name === draft.from);
  // The weakest is what an agent has without a level.
  const levels = info?.levels.slice(1) ?? [];
  const isBlank = !draft.request.trim();

  async function start() {
    if (isStarting) return;
    if (isBlank) return field.current?.focus();
    const asked = {
      project: project.id,
      request: draft.request.trim(),
      recipe: draft.recipe,
      level: draft.level,
      from: from?.name,
    };
    const what = JSON.stringify(asked);
    const sent = draft.sent?.what === what ? draft.sent : { id: crypto.randomUUID(), what };
    change({ sent });
    setStarting(true);
    setWhy(undefined);
    const answer = await post("", { id: sent.id, ...asked } satisfies StartRequest);
    setStarting(false);
    if (!answer.isDone) return setWhy(answer.why);
    store(key);
    // The user may have gone on to another screen.
    if (location.pathname === newPath(project.id)) replaceWith(threadPath(answer.name));
  }
  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    void start();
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
              value={draft.request}
              readOnly={isStarting}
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
                      isOn={draft.recipe === undefined}
                      onPick={() => change({ recipe: undefined })}
                    />
                    {info?.recipes.map((recipe) => {
                      const [name = capital(recipe), about] = KINDS.get(recipe) ?? [];
                      const isOn = draft.recipe === recipe;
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
                        aria-pressed={draft.level === level}
                        onClick={() => change({ level })}
                      >
                        {level === undefined ? "Usual" : capital(level)}
                      </button>
                    ))}
                  </div>
                </section>
                <Picker
                  label="Builds on"
                  value={from?.name ?? ""}
                  shown={from?.title ?? "Nothing"}
                  onPick={(name) => change({ from: name || undefined })}
                >
                  <option value="">Nothing</option>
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
          {why ? <Notice>{wordsFor("start", why)}</Notice> : null}
          <div>
            <button type="submit" className="btn btn-primary" aria-disabled={isBlank || isStarting}>
              {isStarting ? "Starting" : "Start"}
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
