// How a project gets here. The user's own coding agent connects it, so this only says how.
import { useEffect, useRef } from "react";

import { detailsPath, replaceWith, SETTINGS } from "./address.ts";
import { Icon } from "./icon.tsx";
import { useFreshProjects, useLive } from "./live.ts";
import { Copy, Screen } from "./parts.tsx";

const SAY = "connect this project to the factory";

function How() {
  useFreshProjects();
  return (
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
        <li>
          It tries the settings on a fresh copy of the project. When they work, the project is in your list if its
          folder is next to the folder that the factory was cloned into.
        </li>
      </ol>
      <p className="note muted">
        Is it somewhere else? Tell your coding agent there to give the factory your first request. Then it is in your
        list too.
      </p>
    </div>
  );
}

export const NoProjects = () => (
  <Screen
    title="Projects"
    right={
      <a className="icon-btn narrow-only" href={SETTINGS} aria-label="Settings">
        <Icon name="gear" size={24} />
      </a>
    }
  >
    <div className="stack-s">
      <h2 className="heading">No projects yet</h2>
      <How />
    </div>
  </Screen>
);

export function ConnectScreen({ back }: { back: string }) {
  const { projects } = useLive();
  const before = useRef<string[]>(undefined);
  useEffect(() => {
    if (!projects) return;
    before.current ??= projects.map((p) => p.id);
    const added = projects.find((p) => !before.current?.includes(p.id));
    if (added) replaceWith(detailsPath(added.id));
  }, [projects]);
  return (
    <Screen title="Connect a project" back={back}>
      <How />
    </Screen>
  );
}
