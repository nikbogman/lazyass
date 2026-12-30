// One document of a thread, on a screen of its own.
import { useEffect, useState } from "react";

import type { Thread } from "../../factory/src/api/types.ts";
import { threadPath } from "./address.ts";
import { Markdown } from "./markdown.tsx";
import { Notice, Screen } from "./parts.tsx";
import { titleOf } from "./results.tsx";

/** The sections of a spec that are for people. The user's own words come before them, and may have headings too. */
function forPeople(spec: string, isComplete: boolean): string {
  const recipe = [...spec.matchAll(/^## Recipe[ \t]*$/gm)].at(-1);
  if (!recipe) return spec;
  const after = spec.slice(recipe.index + recipe[0].length);
  const first = after.search(/^## /m);
  if (first < 0) return spec;
  const text = after
    .slice(first)
    .replace(/^## Title[ \t]*\r?\n(?:(?!## ).*\n?)*/m, "") // it stands above the document
    .replace(/^## Assumptions[ \t]*$/m, "## Decided for you");
  // Nobody ticks them off, but no thread is complete before all of it is.
  return isComplete ? text.replace(/^(\s*- )\[ \]/gm, "$1[x]") : text;
}

export function DocumentScreen({ thread, file }: { thread: Thread; file: string }) {
  const [text, setText] = useState<string>();
  const [failed, setFailed] = useState<"gone" | "offline">();
  const [tries, setTries] = useState(0);
  // A change of direction writes it again.
  const { name, updatedAt } = thread;
  useEffect(() => {
    const left = new AbortController();
    const load = async () => {
      try {
        const path = `/v1/threads/${encodeURIComponent(name)}/documents/${encodeURIComponent(file)}`;
        const response = await fetch(path, { signal: left.signal });
        const said = await response.text();
        if (left.signal.aborted) return;
        if (response.ok) setText(said);
        setFailed(response.ok ? undefined : response.status === 404 ? "gone" : "offline");
      } catch {
        if (!left.signal.aborted) setFailed("offline");
      }
    };
    void load();
    return () => left.abort();
  }, [name, file, updatedAt, tries]);

  const again = { label: "Try again", onClick: () => setTries(tries + 1) };
  return (
    <Screen title={titleOf(file)} of={thread.title} back={threadPath(name)}>
      {failed === "gone" ? <Notice>This thread doesn't have this document anymore.</Notice> : null}
      {failed === "offline" ? <Notice again={again}>This document could not be loaded.</Notice> : null}
      {text !== undefined ? (
        <div className="doc">
          <Markdown>{file === "spec.md" ? forPeople(text, thread.isComplete) : text}</Markdown>
        </div>
      ) : failed ? null : (
        <p className="muted" role="status">
          Loading the document
        </p>
      )}
    </Screen>
  );
}
