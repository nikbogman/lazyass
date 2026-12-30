// The projects there are: one per repository, however many copies of it are on this machine.
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { mapSize } from "../app-checks/map.ts";
import type { Config } from "../config.ts";
import { messageOf } from "../errors.ts";
import { gitTry } from "../git.ts";
import { home, REPO } from "../paths.ts";
import { load } from "../state.ts";
import { configOf } from "./config.ts";
import { ActionError } from "./shared.ts";
import { cannotPublish } from "./start.ts";

/** `id` is the same for every copy, and tells nothing about where one is. `name` is the folder of the chosen copy. */
export type Project = { id: string; name: string };
type Copy = { folder: string; id: string; isNamed: boolean; isClone: boolean; isConnected: boolean };

/** The same text for every way to write the address of one repository. */
function repositoryOf(origin: string, folder: string): string {
  const url = origin
    .replaceAll("\\", "/")
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "");
  const [, host = "", path = ""] =
    /^(?!file:)[a-z+]+:\/\/(?:[^@/]*@)?([^:/]+)(?::\d+)?\/+(.+)$/i.exec(url) ??
    /^(?!file:)(?:[^@/]*@)?([^:/]{2,}):\/*(.+)$/i.exec(url) ??
    [];
  if (!host) return url.startsWith("file:") ? url : resolve(folder, url).replaceAll("\\", "/");
  // An ssh address may name an alias from the user's ssh config, such as "github-work".
  if (/(^|\.)github\.com$|^[^.]*github[^.]*$/i.test(host)) return `github.com/${path}`.toLowerCase();
  return `${host.toLowerCase()}/${path}`;
}

async function copyAt(folder: string): Promise<Copy> {
  const isConnected = existsSync(join(folder, "lazyass.toml"));
  // A folder in a clone, a file in a worktree.
  const dotGit = existsSync(join(folder, ".git")) ? statSync(join(folder, ".git")) : undefined;
  const origin = dotGit && (await gitTry(folder, ["remote", "get-url", "origin"]).catch(() => undefined));
  const url = origin?.code === 0 ? origin.out.trim() : "";
  // Without a remote, or without the folder, there is nothing to tell that another copy is the same project.
  const repository = url ? repositoryOf(url, folder) : existsSync(folder) ? realpathSync.native(folder) : folder;
  return {
    folder,
    id: new Bun.CryptoHasher("sha256").update(repository).digest("hex").slice(0, 16),
    isNamed: basename(folder).toLowerCase() === basename(repository).toLowerCase(),
    isClone: dotGit?.isDirectory() ?? false,
    isConnected,
  };
}

/** The folders next to lazyass that have a lazyass.toml. */
function siblings(): string[] {
  const dir = dirname(REPO);
  return readdirSync(dir)
    .map((name) => join(dir, name))
    .filter((folder) => existsSync(join(folder, "lazyass.toml")) && existsSync(join(folder, ".git")));
}

/** The project folder of every feature. */
function used(): string[] {
  const dir = join(home(), "features");
  return (existsSync(dir) ? readdirSync(dir) : []).flatMap((name) => {
    try {
      return load(name)?.project ?? [];
    } catch {
      return []; // damaged: `status` says so
    }
  });
}

/** Every copy, the best one of each project first. */
async function copies(): Promise<Copy[]> {
  const all = await Promise.all([...new Set([...siblings(), ...used()])].map(copyAt));
  const rank = (c: Copy) => (c.isConnected ? 4 : 0) + (c.isNamed ? 2 : 0) + (c.isClone ? 1 : 0);
  return all.sort((a, b) => rank(b) - rank(a) || (a.folder < b.folder ? -1 : 1));
}

/** Tells the project of the features' folders, without looking again for each. */
export async function projectNames(): Promise<(folder: string) => Project> {
  const all = await copies();
  return (folder) => {
    const id = all.find((c) => c.folder === folder)?.id ?? "";
    return { id, name: basename(all.find((c) => c.id === id)?.folder ?? folder) };
  };
}

/** The folder a new feature of this project starts from: that of the feature it builds on, which has its branch. */
export async function folderOf(id: string, from?: string): Promise<string | undefined> {
  const own = (await copies()).filter((c) => c.id === id && c.isConnected);
  const parent = from === undefined ? undefined : load(from)?.project;
  return (own.find((c) => c.folder === parent) ?? own[0])?.folder;
}

/**
 * `problem`: why a start would be refused. Without a config, that is what is wrong. `map`: its feature map, or why that could
 * not be read.
 */
export type ProjectDetails = Project & {
  config?: Config;
  problem?: ActionError;
  map?: { files: number; behind: number } | { failed: unknown };
};

export async function projects(): Promise<ProjectDetails[]> {
  const all = (await copies()).filter((c) => c.isConnected);
  const chosen = all.filter((c, i) => all.findIndex((other) => other.id === c.id) === i);
  const found = await Promise.all(
    chosen.map(async ({ id, folder }): Promise<ProjectDetails> => {
      const project = { id, name: basename(folder) };
      try {
        const config = configOf(folder);
        const [problem, map] = await Promise.all([
          cannotPublish(folder, true),
          mapSize(folder, config).catch((failed: unknown) => ({ failed })),
        ]);
        return { ...project, config, problem, map };
      } catch (e) {
        if (e instanceof ActionError) return { ...project, problem: e };
        const problem = new ActionError("failed", "This project could not be checked.", {
          full: messageOf(e),
          cause: e,
        });
        return { ...project, problem };
      }
    }),
  );
  return found.sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
}
