import { useEffect, useRef, useState } from "react";

import { detailsPath, projectPath, replaceWith, useAddress } from "./address.ts";
import { ConnectScreen, NoProjects } from "./connect.tsx";
import { DetailsScreen } from "./details.tsx";
import { DocumentScreen } from "./document.tsx";
import { useLive } from "./live.ts";
import { Empty, Groups, NewRequest, Offline, Tabs } from "./parts.tsx";
import { Bar, ChangeProject, Sidebar } from "./projects.tsx";
import { RequestScreen } from "./request.tsx";
import { SettingsScreen } from "./settings.tsx";
import { ThreadScreen } from "./thread.tsx";
import { projectsOf, type ProjectView } from "./view.ts";

const ThreadList = ({ project }: { project: ProjectView }) => (
  <main>
    <title>{`Threads · ${project.name}`}</title>
    <div className="stack">
      <h1 className="sr">Threads</h1>
      <Offline />
      {project.threads.length ? (
        <>
          <div className="narrow-only">
            <div className="stack-m">
              <Groups project={project.id} threads={project.threads} inSidebar={false} />
            </div>
          </div>
          <p className="muted wide-only">Open a thread on the left.</p>
        </>
      ) : (
        <Empty
          title="No threads yet"
          text="Everything you ask for gets its own thread here, so you can see who works on it and what needs you."
        >
          <NewRequest project={project.id} kind="primary" />
        </Empty>
      )}
    </div>
  </main>
);

/** `text`: while the server has not answered yet. */
const Nothing = ({ title, text }: { title?: string; text: string }) => (
  <main>
    <title>{title ?? "Threads"}</title>
    <div className="stack">
      <Offline />
      {title ? (
        <Empty title={title} text={text}>
          <a className="btn btn-secondary" href="/">
            Go to your threads
          </a>
        </Empty>
      ) : (
        <p className="muted" role="status">
          {text}
        </p>
      )}
    </div>
  </main>
);

export function App() {
  const live = useLive();
  const { path, screen, isChangingProject, shot } = useAddress();
  const projects = projectsOf(live);
  const thread = screen.at === "thread" || screen.at === "document" ? live.threads?.get(screen.name) : undefined;

  const [lastShown, setLastShown] = useState<string>();
  function current(): ProjectView | undefined {
    if ("id" in screen) return projects.find((p) => p.id === screen.id);
    if (thread) return projects.find((p) => p.id === thread.projectId);
    const shown = projects.find((p) => p.id === lastShown);
    if (shown) return shown;
    // The one with the latest news. Only for the first look: later news must not change the list under the user's finger.
    const latest = Math.max(...projects.flatMap((p) => p.threads.map((t) => t.updatedAt)));
    return projects.find((p) => p.threads.some((t) => t.updatedAt === latest)) ?? projects[0];
  }
  const project = current();
  // Before the first thread there is no news to choose by, so what is shown then is not final.
  const isChosen = "id" in screen || projects.some((p) => p.threads.length > 0);
  const id = isChosen ? project?.id : undefined;
  if (id && id !== lastShown) setLastShown(id);
  useEffect(() => {
    if (path === "/" && id) replaceWith(projectPath(id) + location.search);
  }, [path, id]);

  const pathBefore = useRef(path);
  useEffect(() => {
    const before = pathBefore.current;
    pathBefore.current = path;
    // "/" only gives way to the address of what it shows.
    if (before === path || before === "/") return;
    const heading = document.querySelector<HTMLElement>("main :is(h1, h2)");
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true }); // Back has put the scroll position where it was
  }, [path]);

  const others = projects.reduce((n, p) => n + (p === project ? 0 : p.needsYou), 0);
  const isList = !!project && (screen.at === "project" || screen.at === "start");
  // The two screens that a narrow window changes between with the tabs.
  const tab = isList ? "threads" : project && screen.at === "details" ? "details" : undefined;
  const back = project ? projectPath(project.id) : "/";

  function content() {
    if (!live.threads) return <Nothing text="Loading your threads" />;
    const running = [...live.threads.values()].filter((t) => t.status === "running").length;
    if (screen.at === "settings") return <SettingsScreen back={back} running={running} />;
    if (screen.at === "connect") return <ConnectScreen back={back} />;
    if (screen.at === "details" && project) return <DetailsScreen key={project.id} project={project} />;
    if (screen.at === "new" && project) return <RequestScreen key={project.id} project={project} running={running} />;
    if (thread && screen.at === "document") return <DocumentScreen key={path} thread={thread} file={screen.file} />;
    if (thread && project)
      return <ThreadScreen key={thread.name} {...{ thread, running, shot, path }} project={project.name} />;
    if (screen.at === "thread" || screen.at === "document")
      return <Nothing title="No such thread" text="It may have been removed." />;
    if (isList) return <ThreadList key={project.id} project={project} />;
    if (screen.at !== "nowhere" && !live.projects) return <Nothing text="Looking for your projects" />;
    if (screen.at === "start") return <NoProjects />;
    return <Nothing title="Nothing here" text="There is no screen at this address." />;
  }

  return (
    <div className="la desk">
      <Sidebar project={project} others={others} open={thread?.name} at={screen.at} />
      {project && tab ? (
        <div className="desk-bar">
          <Bar project={project} others={others} hasNew={tab === "threads"} />
        </div>
      ) : null}
      {content()}
      {project && tab ? (
        <div className="desk-tabs">
          <Tabs project={project} at={tab} />
        </div>
      ) : null}
      {isChangingProject && project ? (
        <ChangeProject
          projects={projects}
          now={project.id}
          path={path}
          pathOf={tab === "details" ? detailsPath : projectPath}
        />
      ) : null}
    </div>
  );
}
