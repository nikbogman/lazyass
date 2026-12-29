// What holds for every project: how many threads run at once, how the page looks, and what is on the computer.
import { type ReactNode, useEffect, useState } from "react";

import type { Cleaned, Connection } from "../../factory/src/api/types.ts";
import { maybe, oneOf, shape } from "../../factory/src/guards.ts";
import { CLAUDE, GITHUB } from "./brands.ts";
import { Detail } from "./details.tsx";
import { Icon } from "./icon.tsx";
import { loadProjects, read, useLive } from "./live.ts";
import { choose, LOOKS, useLook } from "./look.ts";
import { clean, forgetCleaning, setPlaces, useCleaning, usePlaces } from "./machine.ts";
import { Copy, Notice, Screen } from "./parts.tsx";
import { canTryAgain, wordsFor } from "./send.ts";

const Setting = (props: { title: string; about: string; isInline?: boolean; children?: ReactNode }) => (
  <section className={`setting${props.isInline ? " inline" : ""}`}>
    <div>
      <h2 className="body strong">{props.title}</h2>
      <p className="note muted">{props.about}</p>
    </div>
    {props.children}
  </section>
);

function ThreadsAtOnce({ running }: { running: number }) {
  const { info } = useLive();
  const { wanted, why } = usePlaces();
  const places = why ? info?.threads : (wanted ?? info?.threads);
  const step = (label: string, to: number | undefined, sign: ReactNode) => (
    <button
      type="button"
      className="icon-btn"
      aria-label={label}
      aria-disabled={to === undefined}
      onClick={() => (to === undefined ? undefined : void setPlaces(to))}
    >
      {sign}
    </button>
  );
  const about =
    places === undefined
      ? "How many threads run together."
      : `${running} of ${places} running. New ones ${running < places ? "start right away" : "wait their turn"}.`;
  return (
    <div className="stack-s">
      <Setting title="Threads at once" about={about} isInline>
        {places === undefined ? null : (
          <div className="stepper">
            {step(
              "Fewer threads at once",
              places > 1 ? places - 1 : undefined,
              <span aria-hidden="true" className="heading">
                −
              </span>,
            )}
            <output aria-label="threads at once">{places}</output>
            {step("More threads at once", places + 1, <Icon name="plus" />)}
          </div>
        )}
      </Setting>
      {info?.settingsProblem ? (
        <Notice again={{ label: "Try again", onClick: () => void loadProjects() }}>{info.settingsProblem}</Notice>
      ) : null}
      {why && wanted !== undefined ? (
        <Notice again={canTryAgain(why) ? { label: "Try again", onClick: () => void setPlaces(wanted) } : undefined}>
          {wordsFor("settings", why)}
        </Notice>
      ) : null}
    </div>
  );
}

function Look() {
  const look = useLook();
  return (
    <Setting title="Look" about="Same as your device follows light and dark.">
      <div className="seg" role="group" aria-label="Look">
        {LOOKS.map((one) => (
          <button key={one} type="button" aria-pressed={one === look} onClick={() => choose(one)}>
            {one.slice(0, 1).toUpperCase() + one.slice(1)}
          </button>
        ))}
      </div>
    </Setting>
  );
}

/** What was removed, and each one that stays with the reason. */
function Outcome({ threads, freedBytes }: Cleaned) {
  const removed = threads.filter((t) => t.result === "cleaned").length;
  const told = threads.filter((t) => t.why !== undefined);
  const size = freedBytes < 1e6 ? "less than 1 MB" : `${Math.round(freedBytes / 1e6)} MB`;
  return (
    <div className="stack-s" role="status">
      <p>
        {removed
          ? `Removed ${removed} working ${removed === 1 ? "copy" : "copies"}. That freed ${size}.`
          : "Nothing was removed."}
      </p>
      {told.length ? (
        <ul className="kept">
          {told.map(({ name, result, why }) => (
            <li key={name}>
              <span className="strong">{name}</span> {result === "cleaned" ? "is removed." : "was not removed:"} {why}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function Copies({ merged }: { merged: number }) {
  const cleaning = useCleaning();
  useEffect(() => forgetCleaning, []);
  const isBusy = cleaning.is === "busy";
  const about =
    merged === 0
      ? "No merged thread takes up space now."
      : merged === 1
        ? "1 merged thread still takes up space. Its history stays."
        : `${merged} merged threads still take up space. Their history stays.`;
  return (
    <div className="stack-s">
      <Setting title="Finished working copies" about={about} isInline>
        {merged || isBusy ? (
          <button type="button" className="btn btn-secondary" aria-disabled={isBusy} onClick={() => void clean()}>
            {isBusy ? "Removing" : "Remove"}
          </button>
        ) : null}
      </Setting>
      {cleaning.is === "done" ? <Outcome {...cleaning.said} /> : null}
      {cleaning.is === "failed" ? (
        <Notice again={canTryAgain(cleaning.why) ? { label: "Try again", onClick: () => void clean() } : undefined}>
          {wordsFor("clean", cleaning.why)}
        </Notice>
      ) : null}
    </div>
  );
}

const isConnection = shape<Connection>({ is: maybe(oneOf(["connected", "logged_out", "not_installed"])) });

/** Each one asks for itself, so that a slow answer keeps no other waiting. */
function Service(props: { name: string; path: string; mark: { color: string; path: string }; login: string }) {
  const { name, path, mark, login } = props;
  /** Missing while it is asked. */
  const [found, setFound] = useState<Connection>();
  const [asks, setAsks] = useState(0);
  useEffect(() => {
    let isLeft = false;
    void read(path, isConnection)
      .catch(() => ({}))
      .then((said) => (isLeft ? undefined : setFound(said)));
    return () => void (isLeft = true);
  }, [path, asks]);
  const again = () => {
    setFound(undefined);
    setAsks(asks + 1);
  };
  const brand = (
    <span className="brand">
      <svg width={24} height={24} viewBox="0 0 24 24" fill={mark.color} aria-hidden="true">
        <path d={mark.path} />
      </svg>
      {name}
    </span>
  );
  if (!found)
    return (
      <Detail name={brand}>
        <span className="note muted">Checking</span>
      </Detail>
    );
  if (found.is === "connected")
    return (
      <Detail name={brand}>
        <span className="ok">
          <Icon name="check" />
          <span className="sr">Connected</span>
        </span>
      </Detail>
    );
  const how =
    found.is === "logged_out" ? (
      <span className="say">
        <span>
          Not connected. Log in on the computer with: <code>{login}</code>
        </span>
        <Copy text={login} label={`Copy the login command of ${name}`} />
      </span>
    ) : found.is === "not_installed" ? (
      <>
        <code>{login.split(" ")[0]}</code> isn't installed on the computer.
      </>
    ) : (
      "It could not be asked, so this is not known."
    );
  return (
    <Detail name={brand} note={how}>
      <button type="button" className="btn btn-secondary btn-s" aria-label={`Check ${name} again`} onClick={again}>
        Check again
      </button>
    </Detail>
  );
}

const Services = () => (
  <section>
    <h2 className="heading">Connections</h2>
    <dl>
      <Service name="GitHub" path="/v1/connections/github" mark={GITHUB} login="gh auth login" />
      <Service name="Claude" path="/v1/connections/claude" mark={CLAUDE} login="claude auth login" />
    </dl>
  </section>
);

export function SettingsScreen({ back, running }: { back: string; running: number }) {
  const { threads } = useLive();
  useEffect(() => void loadProjects(), []); // another tab, or the command, may have changed the number
  const merged = [...(threads?.values() ?? [])].filter((t) => t.pullRequest === "merged" && t.hasCopy).length;
  return (
    <Screen title="Settings" back={back}>
      <ThreadsAtOnce running={running} />
      <Look />
      <Copies merged={merged} />
      <Services />
    </Screen>
  );
}
