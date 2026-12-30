// Running git.
import { delimiter, join } from "node:path";

import { home } from "./paths.ts";
import { exec } from "./process.ts";

export async function git(cwd: string, args: string[], input?: string): Promise<string> {
  const r = await gitTry(cwd, args, input);
  if (r.code !== 0)
    throw new Error(`git ${args.join(" ")} failed: ${r.err.trim() || r.out.trim() || `exit code ${r.code}`}`);
  return r.out;
}

export const gitTry = (cwd: string, args: string[], input?: string) =>
  exec(["git", "-c", "core.quotePath=false", ...args], {
    cwd,
    input,
    timeoutMs: 180_000,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      // In a worktree that lost its .git, git must not go on to a repository around it, such as dotfiles in the home folder.
      GIT_CEILING_DIRECTORIES: [process.env.GIT_CEILING_DIRECTORIES, join(home(), "worktrees")]
        .filter(Boolean)
        .join(delimiter),
    },
  });

export const zlist = (out: string) => out.split("\0").filter(Boolean);
export const tracked = async (wt: string) => new Set(zlist(await git(wt, ["ls-files", "-z"])));
export const untracked = async (wt: string) => zlist(await git(wt, ["ls-files", "-z", "-o", "--exclude-standard"]));

/** The freshly fetched default branch of origin. */
export async function baseOf(root: string): Promise<{ base: string; baseSha: string }> {
  const sha = async (ref: string) =>
    (await gitTry(root, ["rev-parse", "--verify", "-q", `${ref}^{commit}`])).out.trim();
  await git(root, ["fetch", "--quiet", "origin"]);
  const head = /^ref: refs\/heads\/(\S+)\s+HEAD/m.exec(
    await git(root, ["ls-remote", "--symref", "origin", "HEAD"]),
  )?.[1];
  for (const base of [head, "main", "master"]) {
    const baseSha = base && (await sha(`refs/remotes/origin/${base}`));
    if (base && baseSha) return { base, baseSha };
  }
  throw new Error("Can't find the default branch of origin.");
}

/** Whether `commit` has all of `ancestor`. */
export async function isAncestor(cwd: string, ancestor: string, commit: string): Promise<boolean> {
  const r = await gitTry(cwd, ["merge-base", "--is-ancestor", ancestor, commit]);
  if (r.code > 1) throw new Error(`git merge-base failed: ${r.err}`);
  return r.code === 0;
}

export const revParse = async (cwd: string, ref: string) => (await git(cwd, ["rev-parse", ref])).trim();

/** A commit of `tree` that merges `theirs` into `ours`. No branch moves. */
export const commitTree = async (cwd: string, tree: string, [ours, theirs]: [string, string], message: string) =>
  (await git(cwd, ["commit-tree", tree, "-p", ours, "-p", theirs, "-m", message])).trim();

/**
 * The tree that merging two commits gives, without touching a worktree or an index, so no merge is ever
 * left in progress. Conflicted files hold markers labelled with the two arguments. Needs git 2.38.
 */
export async function mergeTree(cwd: string, ours: string, theirs: string) {
  const run = async (args: string[]) => {
    const merge = ["-c", "merge.directoryRenames=false", "merge-tree", "--write-tree", "--name-only", ...args];
    const r = await gitTry(cwd, [...merge, ours, theirs]);
    if (r.code > 1) throw new Error(`git merge-tree failed (git 2.38 or later is needed): ${r.err.trim()}`);
    return r;
  };
  const r = await run(["-z", "--no-messages"]);
  const [tree = "", ...conflicted] = zlist(r.out).map((p) => p.trim());
  // After the tree and the files comes an empty line, then what git says.
  const messages = r.code === 1 ? (await run([])).out.replace(/\r\n/g, "\n").split("\n\n").slice(1).join("\n\n") : "";
  return { tree, conflicted, messages: messages.trim() };
}
