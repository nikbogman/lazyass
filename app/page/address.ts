// Which screen an address stands for. Links are plain `<a href>`: the browser's Navigation API turns them into a
// change of screen. A browser without it loads the page again, which works too.
import { useSyncExternalStore } from "react";

export type Screen =
  | { at: "start" }
  | { at: "project"; id: string }
  | { at: "details"; id: string }
  | { at: "new"; id: string }
  | { at: "thread"; name: string }
  | { at: "document"; name: string; file: string }
  | { at: "settings" }
  | { at: "connect" }
  | { at: "nowhere" };

export const projectPath = (id: string) => `/projects/${encodeURIComponent(id)}`;
export const newPath = (id: string) => `${projectPath(id)}/new`;
export const detailsPath = (id: string) => `${projectPath(id)}/details`;
export const threadPath = (name: string) => `/threads/${encodeURIComponent(name)}`;
/** Without the .md: the server takes an address that ends like a file for one. */
export const documentPath = (name: string, file: string) =>
  `${threadPath(name)}/documents/${encodeURIComponent(file.replace(/\.md$/, ""))}`;
export const SETTINGS = "/settings";
export const CONNECT = "/connect";

function screenAt(pathname: string): Screen {
  if (pathname === "/") return { at: "start" };
  if (pathname === SETTINGS) return { at: "settings" };
  if (pathname === CONNECT) return { at: "connect" };
  const [, kind, part, ...more] = pathname.split("/");
  if (!part) return { at: "nowhere" };
  try {
    if (kind === "projects" && more.join("/") === "new") return { at: "new", id: decodeURIComponent(part) };
    if (kind === "projects" && more.join("/") === "details") return { at: "details", id: decodeURIComponent(part) };
    if (kind === "threads" && more[0] === "documents" && more[1] && more.length === 2)
      return { at: "document", name: decodeURIComponent(part), file: `${decodeURIComponent(more[1])}.md` };
    if (more.length) return { at: "nowhere" };
    if (kind === "projects") return { at: "project", id: decodeURIComponent(part) };
    if (kind === "threads") return { at: "thread", name: decodeURIComponent(part) };
  } catch {
    // not an address of ours
  }
  return { at: "nowhere" };
}

/** What lies over a screen: `?projects` the list of projects, `?shot=<file>` a screenshot of the thread. */
export const shotPath = (file: string) => `?shot=${encodeURIComponent(file)}`;
const isCovered = (url: URL) => url.searchParams.has("projects") || url.searchParams.has("shot");

const subscribe = (changed: () => void) => {
  window.navigation?.addEventListener("currententrychange", changed);
  return () => window.navigation?.removeEventListener("currententrychange", changed);
};

export function useAddress() {
  const url = new URL(useSyncExternalStore(subscribe, () => location.href));
  const { pathname: path, searchParams } = url;
  const shot = searchParams.get("shot") ?? undefined;
  return { path, screen: screenAt(path), isChangingProject: searchParams.has("projects"), shot };
}

/** Goes to another screen without a step back to this one. */
export function replaceWith(path: string) {
  if (window.navigation) window.navigation.navigate(path, { history: "replace" });
  else location.replace(path);
}

/** Closes what lies over the screen. It is no place to go back to, so this goes back if `path` is where it was opened. */
export function uncover(path: string) {
  if (!isCovered(new URL(location.href))) return;
  const { navigation } = window;
  const index = navigation?.currentEntry?.index ?? 0;
  if (navigation?.entries()[index - 1]?.url === new URL(path, location.href).href) navigation.back();
  else replaceWith(path);
}

export function followLinks() {
  window.navigation?.addEventListener("navigate", (e) => {
    if (!e.canIntercept || e.hashChange || e.downloadRequest !== null || e.navigationType === "reload") return;
    const [from, to] = [new URL(location.href), new URL(e.destination.url)];
    if (isCovered(from) && e.navigationType === "push") {
      e.preventDefault();
      return queueMicrotask(() => uncover(to.href));
    }
    // The page moves the focus itself. On the same path only what lies over it changes.
    e.intercept({ focusReset: "manual", scroll: from.pathname === to.pathname ? "manual" : "after-transition" });
  });
}
