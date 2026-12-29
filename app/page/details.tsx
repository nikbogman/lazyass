// A project: how its work is prepared, tested and put live, as its settings file has it.
import type { ReactNode } from "react";

import type { Project } from "../../factory/src/api/types.ts";
import { loadProjects, useFreshProjects, useLive } from "./live.ts";
import { Copy, NewRequest, Notice, Offline } from "./parts.tsx";
import type { ProjectView } from "./view.ts";

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section>
    <h2 className="heading">{title}</h2>
    <dl>{children}</dl>
  </section>
);

export const Detail = ({ name, children, note }: { name: ReactNode; children: ReactNode; note?: ReactNode }) => (
  <div className="detail">
    <dt>{name}</dt>
    <dd className="val">{children}</dd>
    {note ? <dd className="full">{note}</dd> : null}
  </div>
);

const Codes = ({ all }: { all: string[] }) =>
  all.length ? (
    <span className="codes">
      {all.map((one, i) => (
        <code key={i}>{one}</code>
      ))}
    </span>
  ) : (
    "None"
  );

function About({ settings, screens }: { settings: NonNullable<Project["settings"]>; screens: Project["screens"] }) {
  const { setup, check, copy, offLimits, preview, deploy, level } = settings;
  const isUnreadable = screens === "unreadable";
  const { all, changed } = (!isUnreadable && screens) || { all: 0, changed: 0 };
  return (
    <>
      <Section title="Environment">
        <Detail name="Prepare a copy">
          <Codes all={setup} />
        </Detail>
        <Detail name="Test it">
          <Codes all={check} />
        </Detail>
        <Detail name="Secret files" note={copy.length ? "Copied along. The agents can't read them." : undefined}>
          <Codes all={copy} />
        </Detail>
        <Detail name="Off limits" note={offLimits.length ? "No agent changes these." : undefined}>
          <Codes all={offLimits} />
        </Detail>
      </Section>
      <Section title="Deployment">
        <Detail name="Try it yourself">
          <Codes all={preview ? [preview] : []} />
        </Detail>
        <Detail name="Put it live" note={deploy ? "You run this yourself, after merging." : undefined}>
          <Codes all={deploy ? [deploy] : []} />
          {deploy ? <Copy text={deploy} label="Copy the deploy command" /> : null}
        </Detail>
      </Section>
      <Section title="Work">
        {level ? (
          <Detail name="Model level" note="Every agent uses at least this level.">
            {level.slice(0, 1).toUpperCase() + level.slice(1)}
          </Detail>
        ) : (
          <Detail name="Model level" note="Each agent uses its usual level.">
            Usual
          </Detail>
        )}
        <Detail
          name="Screens it can check"
          note={
            isUnreadable
              ? "The files that describe them can't be read."
              : changed
                ? `${changed === 1 ? "One screen has changed since it was" : `${changed} screens have changed since they were`} last described.`
                : undefined
          }
        >
          {isUnreadable ? "Not known" : all ? `${all - changed} of ${all}` : "None yet"}
        </Detail>
      </Section>
      <p className="note muted">These come from a settings file in the project.</p>
    </>
  );
}

export function DetailsScreen({ project }: { project: ProjectView }) {
  const { projects } = useLive();
  useFreshProjects();
  const found = projects?.find((p) => p.id === project.id);
  return (
    <main>
      <title>{`Details · ${project.name}`}</title>
      <div className="stack">
        <div className="head narrow-sr">
          <h1 className="title">Details</h1>
        </div>
        <Offline />
        {projects ? null : (
          <p className="muted" role="status">
            Looking for its settings
          </p>
        )}
        {projects && !found ? (
          <Notice>This project is not connected anymore, so nothing new can start in it.</Notice>
        ) : null}
        {found?.problem ? (
          <Notice again={{ label: "Try again", onClick: () => void loadProjects() }}>
            Nothing can start here now: {found.problem}
          </Notice>
        ) : null}
        {found && !found.problem && !project.threads.length ? (
          <>
            <div>
              <h2 className="heading">{project.name} is connected</h2>
              <p>
                This is how it is tested. Is something wrong? Change the settings file in the project, and it shows
                here.
              </p>
            </div>
            <div>
              <NewRequest project={project.id} kind="primary" />
            </div>
          </>
        ) : null}
        {found?.settings ? <About settings={found.settings} screens={found.screens} /> : null}
      </div>
    </main>
  );
}
