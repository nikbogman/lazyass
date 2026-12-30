// Which project: its name is the frame, and the other projects are behind it.
import { useEffect } from "react";

import { CONNECT, detailsPath, newPath, type Screen, SETTINGS, uncover } from "./address.ts";
import { Icon } from "./icon.tsx";
import { loadProjects } from "./live.ts";
import { AllProjects, Count, Groups, Modal, NewRequest } from "./parts.tsx";
import type { ProjectView } from "./view.ts";

const SettingsLink = ({ isOpen = false }: { isOpen?: boolean }) => (
  <a className="item" href={SETTINGS} aria-current={isOpen ? "page" : undefined}>
    <Icon name="gear" />
    <span className="txt">
      <span className="name">Settings</span>
    </span>
  </a>
);

type Props = { project: ProjectView; others: number };

/** The narrow screen's header. */
export const Bar = ({ project, others, hasNew }: Props & { hasNew: boolean }) => (
  <div className="head bar">
    <a className="switch" href="?projects" aria-haspopup="dialog">
      <span className="sr">Project: </span>
      <span className="name">{project.name}</span>
      <Icon name="down" />
    </a>
    <span className="right">
      {hasNew && project.threads.length ? <NewRequest project={project.id} kind="small" /> : null}
      <a className="icon-btn all" href="?projects" aria-haspopup="dialog">
        <span className="sr">All projects</span>
        <AllProjects others={others} />
      </a>
    </span>
  </div>
);

/** The wide screen's: the project and everything in it. */
export const Sidebar = ({ project, others, open, at }: Partial<Props> & { open?: string; at: Screen["at"] }) => (
  <aside className="side">
    {project ? (
      <>
        <div className="proj">
          <div className="projects">
            <a href="?projects" aria-haspopup="dialog">
              <span className="sr">Project: </span>
              <span className="name">{project.name}</span>
              <Icon name="down" />
              <AllProjects others={others ?? 0} />
            </a>
          </div>
          <nav aria-label={project.name}>
            <a className="item act" href={newPath(project.id)} aria-current={at === "new" ? "page" : undefined}>
              <Icon name="plus" />
              <span className="txt">
                <span className="name">New request</span>
              </span>
            </a>
            <a className="item" href={detailsPath(project.id)} aria-current={at === "details" ? "page" : undefined}>
              <Icon name="doc" />
              <span className="txt">
                <span className="name">Details</span>
              </span>
            </a>
          </nav>
        </div>
        <nav className="tree" aria-label="Threads">
          <Groups project={project.id} threads={project.threads} open={open} inSidebar />
          {project.threads.length ? null : (
            <p className="note muted none">No threads yet. They show up here once you ask for something.</p>
          )}
        </nav>
      </>
    ) : (
      <div className="tree" />
    )}
    <nav className="app" aria-label="App">
      <SettingsLink isOpen={at === "settings"} />
    </nav>
  </aside>
);

/** A sheet from below on a narrow screen, a menu under the project's name on a wide one. */
export function ChangeProject(props: {
  projects: ProjectView[];
  now?: string;
  path: string;
  /** The same screen of another project. */
  pathOf: (id: string) => string;
}) {
  const { projects, now, path, pathOf } = props;
  useEffect(() => void loadProjects(), []);
  return (
    <Modal className="sheet" label="Projects" focus="[aria-current]" onClose={() => uncover(path)}>
      <h2 className="heading">Projects</h2>
      <div>
        {projects.map((p) => (
          <a key={p.id} className="item" href={pathOf(p.id)} aria-current={p.id === now || undefined}>
            <span className="txt">
              <span className="name">{p.name}</span>
              <span className="sub">{p.note}</span>
            </span>
            <Count n={p.needsYou} />
            {p.id === now ? <Icon name="check" /> : null}
          </a>
        ))}
        <a className="item act" href={CONNECT}>
          <Icon name="plus" />
          <span className="txt">
            <span className="name">Connect a project</span>
          </span>
        </a>
      </div>
      <div className="last narrow-only">
        <SettingsLink />
      </div>
    </Modal>
  );
}
