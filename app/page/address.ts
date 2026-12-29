// Which screen an address stands for. Links are plain `<a href>`: the browser's Navigation API turns them into a
// change of screen. A browser without it loads the page again, which works too.
import { useSyncExternalStore } from "react";

export type Screen =
  | { at: "start" }
  | { at: "project"; id: string }
  | { at: "new"; id: string }
  | { at: "thread"; name: string }
  | { at: "nowhere" };

export const projectPath = (id: string) => `/projects/${encodeURIComponent(id)}`;
export const newPath = (id: string) => `${projectPath(id)}/new`;
export const threadPath = (name: string) => `/threads/${encodeURIComponent(name)}`;

function screenAt(pathname: string): Screen {
  if (pathname === "/") return { at: "start" };
  const [, kind, part, ...more] = pathname.split("/");
  if (!part) return { at: "nowhere" };
  try {
    if (kind === "projects" && more.join("/") === "new") return { at: "new", id: decodeURIComponent(part) };
    if (more.length) return { at: "nowhere" };
    if (kind === "projects") return { at: "project", id: decodeURIComponent(part) };
    if (kind === "threads") return { at: "thread", name: decodeURIComponent(part) };
  } catch {
    // not an address of ours
  }
  return { at: "nowhere" };
}

/** `?projects` on any screen opens the list of projects over it. */
const hasProjectsOpen = (url: URL) => url.searchParams.has("projects");

const subscribe = (changed: () => void) => {
  window.navigation?.addEventListener("currententrychange", changed);
  return () => window.navigation?.removeEventListener("currententrychange", changed);
};

export function useAddress() {
  const url = new URL(useSyncExternalStore(subscribe, () => location.href));
  return { path: url.pathname, screen: screenAt(url.pathname), isChangingProject: hasProjectsOpen(url) };
}

/** Goes to another screen without a step back to this one. */
export function replaceWith(path: string) {
  if (window.navigation) window.navigation.navigate(path, { history: "replace" });
  else location.replace(path);
}

/** Closes the list of projects. It is no place to go back to, so this goes back if `path` is where it was opened. */
export function leaveProjects(path: string) {
  if (!hasProjectsOpen(new URL(location.href))) return;
  const { navigation } = window;
  const index = navigation?.currentEntry?.index ?? 0;
  if (navigation?.entries()[index - 1]?.url === new URL(path, location.href).href) navigation.back();
  else replaceWith(path);
}

export function followLinks() {
  window.navigation?.addEventListener("navigate", (e) => {
    if (!e.canIntercept || e.hashChange || e.downloadRequest !== null || e.navigationType === "reload") return;
    const [from, to] = [new URL(location.href), new URL(e.destination.url)];
    if (hasProjectsOpen(from) && e.navigationType === "push") {
      e.preventDefault();
      return queueMicrotask(() => leaveProjects(to.href));
    }
    // The page moves the focus itself. On the same path only the list of projects opens or closes.
    e.intercept({ focusReset: "manual", scroll: from.pathname === to.pathname ? "manual" : "after-transition" });
  });
}
