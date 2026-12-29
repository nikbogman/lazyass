// Which project: its name is the frame, and the other projects are behind it.
import { type MouseEvent, useLayoutEffect, useRef } from "react";

import { leaveProjects, projectPath } from "./address.ts";
import { Icon } from "./icon.tsx";
import { loadProjects } from "./live.ts";
import { AllProjects, Count, Groups } from "./parts.tsx";
import type { ProjectView } from "./view.ts";

type Props = { project: ProjectView; others: number };

/** The narrow screen's header. */
export const Bar = ({ project, others }: Props) => (
  <div className="head bar">
    <a className="switch" href="?projects" aria-haspopup="dialog">
      <span className="sr">Project: </span>
      <span className="name">{project.name}</span>
      <Icon name="down" />
    </a>
    <a className="icon-btn all" href="?projects" aria-haspopup="dialog">
      <span className="sr">All projects</span>
      <AllProjects others={others} />
    </a>
  </div>
);

/** The wide screen's: the project and everything in it. */
export const Sidebar = ({ project, others, open }: Partial<Props> & { open?: string }) => (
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
        </div>
        <nav className="tree" aria-label="Threads">
          <Groups threads={project.threads} open={open} inSidebar />
          {project.threads.length ? null : (
            <p className="note muted none">No threads yet. They show up here once you ask for something.</p>
          )}
        </nav>
      </>
    ) : null}
  </aside>
);

/** A sheet from below on a narrow screen, a menu under the project's name on a wide one. */
export function ChangeProject({ projects, now, path }: { projects: ProjectView[]; now?: string; path: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const opened = dialog.current;
    opened?.showModal();
    opened?.querySelector<HTMLElement>("[aria-current]")?.focus(); // `autoFocus` comes before the dialog is open
    void loadProjects();
    return () => opened?.close(); // gives the focus back to what opened it
  }, []);
  const closeOutside = (e: MouseEvent<HTMLDialogElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const isInside = e.clientX >= box.left && e.clientX <= box.right && e.clientY >= box.top && e.clientY <= box.bottom;
    if (e.target === e.currentTarget && !isInside) e.currentTarget.close();
  };
  return (
    <dialog
      ref={dialog}
      className="sheet"
      aria-label="Projects"
      onClick={closeOutside}
      onClose={() => leaveProjects(path)}
    >
      <h2 className="heading">Projects</h2>
      <div>
        {projects.map((p) => (
          <a key={p.id} className="item" href={projectPath(p.id)} aria-current={p.id === now || undefined}>
            <span className="txt">
              <span className="name">{p.name}</span>
              <span className="sub">{p.note}</span>
            </span>
            <Count n={p.needsYou} what="need you" />
            {p.id === now ? <Icon name="check" /> : null}
          </a>
        ))}
      </div>
    </dialog>
  );
}
