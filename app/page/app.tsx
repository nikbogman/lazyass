import { useEffect, useRef, useState } from "react";

import { projectPath, replaceWith, useAddress } from "./address.ts";
import { Icon } from "./icon.tsx";
import { useLive } from "./live.ts";
import { Empty, Groups, NewRequest, Offline, Tabs } from "./parts.tsx";
import { Bar, ChangeProject, Sidebar } from "./projects.tsx";
import { RequestScreen } from "./request.tsx";
import { ThreadScreen } from "./thread.tsx";
import { projectsOf, type ProjectView } from "./view.ts";

const SAY = "connect this project to the factory";

function Copy({ text, label }: { text: string; label: string }) {
  const [isCopied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <button type="button" className="icon-btn" aria-label={isCopied ? "Copied" : label} onClick={() => void copy()}>
      <Icon name={isCopied ? "check" : "copy"} />
    </button>
  );
}

const NoProjects = () => (
  <main>
    <title>Projects</title>
    <div className="stack">
      <div className="head">
        <h1 className="title">Projects</h1>
      </div>
      <Offline />
      <div className="stack-s">
        <h2 className="heading">No projects yet</h2>
        <div className="stack-m">
          <p>A project shows up here once it has a settings file. Your coding agent writes it with you.</p>
          <ol className="steps">
            <li>Open your coding agent in the folder of the project.</li>
            <li>
              Say this:
              <div className="say">
                <code>{SAY}</code>
                <Copy text={SAY} label="Copy what to say" />
              </div>
            </li>
            <li>It tries the settings on a fresh copy of the project. When they work, the project is in your list.</li>
          </ol>
        </div>
      </div>
    </div>
  </main>
);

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
              <Groups threads={project.threads} inSidebar={false} />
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
  const { path, screen, isChangingProject } = useAddress();
  const projects = projectsOf(live);
  const thread = screen.at === "thread" ? live.threads?.get(screen.name) : undefined;

  const [lastShown, setLastShown] = useState<string>();
  function current(): ProjectView | undefined {
    if (screen.at === "project" || screen.at === "new") return projects.find((p) => p.id === screen.id);
    if (thread) return projects.find((p) => p.id === thread.projectId);
    const shown = projects.find((p) => p.id === lastShown);
    if (shown) return shown;
    // The one with the latest news. Only for the first look: later news must not change the list under the user's finger.
    const latest = Math.max(...projects.flatMap((p) => p.threads.map((t) => t.updatedAt)));
    return projects.find((p) => p.threads.some((t) => t.updatedAt === latest)) ?? projects[0];
  }
  const project = current();
  // Before the first thread there is no news to choose by, so what is shown then is not final.
  const isChosen = screen.at === "project" || screen.at === "new" || projects.some((p) => p.threads.length > 0);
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

  function content() {
    if (!live.threads) return <Nothing text="Loading your threads" />;
    const running = [...live.threads.values()].filter((t) => t.status === "running").length;
    if (screen.at === "new" && project) return <RequestScreen key={project.id} project={project} running={running} />;
    if (thread && project) {
      return <ThreadScreen key={thread.name} thread={thread} project={project.name} running={running} />;
    }
    if (screen.at === "thread") return <Nothing title="No such thread" text="It may have been removed." />;
    if (isList) return <ThreadList key={project.id} project={project} />;
    if (screen.at !== "nowhere" && !live.projects) return <Nothing text="Looking for your projects" />;
    if (screen.at === "start") return <NoProjects />;
    return <Nothing title="Nothing here" text="There is no screen at this address." />;
  }

  return (
    <div className="la desk">
      <Sidebar project={project} others={others} open={thread?.name} isNew={screen.at === "new"} />
      {isList ? (
        <div className="desk-bar">
          <Bar project={project} others={others} />
        </div>
      ) : null}
      {content()}
      {isList ? (
        <div className="desk-tabs">
          <Tabs project={project} />
        </div>
      ) : null}
      {isChangingProject && project ? <ChangeProject projects={projects} now={project.id} path={path} /> : null}
    </div>
  );
}
