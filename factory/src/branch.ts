// A feature's branch and worktree: what is on it, and the rules on what may reach GitHub.
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";

import { CONFIG_FILES, MAP } from "./config.ts";
import { git, gitTry, isAncestor, revParse, untracked, zlist } from "./git.ts";
import { worktreeDir } from "./paths.ts";
import { matches } from "./patterns.ts";
import type { State, Tests } from "./state.ts";

/** In `.lazyass/` only the config and the feature map are the project's. */
const isState = (path: string) => {
  const p = path.toLowerCase();
  return p.startsWith(".lazyass/") && !p.startsWith(`${MAP}/`) && !CONFIG_FILES.includes(p);
};

const PREFIX = "lazyass/";
export const branchOf = (name: string) => PREFIX + name;
export const refOf = (name: string) => `refs/heads/${branchOf(name)}`;
/** The feature that a branch is of, if it is one's. */
export const featureOf = (branch: string) => (branch.startsWith(PREFIX) ? branch.slice(PREFIX.length) : undefined);

/** Which of these paths the ignore rules of a checkout match. */
export async function ignored(cwd: string, paths: string[]): Promise<string[]> {
  if (!paths.length) return [];
  const r = await gitTry(cwd, ["check-ignore", "--no-index", "-z", "--stdin"], paths.join("\0") + "\0");
  if (r.code > 1) throw new Error(`git check-ignore failed: ${r.err}`);
  return zlist(r.out);
}

/**
 * What the commits on the branch touched. A merge that brought in the base (a parent the base already has)
 * counts only for how it differs from that parent: what the base itself did is not the branch's work, but
 * what the merge changed, or set back to an older version, is. Any other merge counts against every parent.
 */
async function touched(s: State, wt: string, unpushed: boolean): Promise<string[]> {
  const branch = refOf(s.name);
  // Without a "--" after them, git looks for files with these names, and fails if there is one or the path is too long.
  const range = [...(unpushed ? [branch, "--not", "--remotes=origin"] : [`${s.baseSha}..${branch}`]), "--"];
  const names = ["-z", "--name-only", "--no-renames"];
  const paths = zlist(await git(wt, ["log", "--format=", ...names, "--no-merges", ...range]));
  const merges = (await git(wt, ["rev-list", "--merges", "--parents", ...range])).split("\n").filter(Boolean);
  const onGitHub = async (commit: string) =>
    !(await git(wt, ["rev-list", "-1", commit, "--not", "--remotes=origin", "--"])).trim();
  for (const line of merges) {
    const [merge = "", ...parents] = line.trim().split(" ");
    let main: string | undefined;
    for (const parent of parents)
      if ((await isAncestor(wt, parent, s.baseSha)) || (unpushed && (await onGitHub(parent)))) main = parent;
    for (const parent of main ? [main] : parents)
      paths.push(...zlist(await git(wt, ["diff-tree", "-r", ...names, parent, merge, "--"])));
  }
  return paths;
}

/**
 * Paths that must never reach GitHub: anything a commit on the branch touched (not just the final diff),
 * plus uncommitted work. Returns them with the reason.
 * `unpushedTo`: look at every commit that is not on GitHub instead, for a push to this base there.
 */
export async function forbidden(s: State, unpushedTo?: string): Promise<Map<string, string>> {
  const wt = worktreeDir(s.name);
  const committed = await touched(s, wt, unpushedTo !== undefined);
  const own = new Set([...s.copied, ...s.setupFiles]);
  const pending = [
    ...zlist(await git(wt, ["diff", "-z", "--name-only", "--no-renames", "HEAD", "--"])),
    ...(await untracked(wt)).filter((p) => !own.has(p)),
  ];
  const paths = [...new Set([...committed, ...pending].map((p) => p.replace(/^\n/, "")))].filter(Boolean);
  // Ignore rules of the main checkout too: an agent can edit the worktree's .gitignore.
  const ignoredSet = new Set([...(await ignored(s.project, paths)), ...(await ignored(wt, paths))]);
  // What is not on GitHub yet may itself hold the bad file.
  const tree = unpushedTo === undefined ? s.baseSha : `refs/remotes/origin/${unpushedTo}`;
  const inBase = new Set(zlist(await git(wt, ["ls-tree", "-r", "-z", "--name-only", tree])));
  const copied = new Set(s.copied.map((p) => p.toLowerCase()));
  const found = new Map<string, string>();
  for (const p of paths) {
    if (isState(p)) found.set(p, "feature state");
    else if (CONFIG_FILES.includes(p.toLowerCase()) || s.config.offLimits.some((g) => matches(p, g)))
      found.set(p, "off limits");
    else if (copied.has(p.toLowerCase())) found.set(p, "brought in by copy");
    else if (ignoredSet.has(p) && !inBase.has(p)) found.set(p, "git-ignored");
  }
  return found;
}

export const listForbidden = (bad: Map<string, string>) =>
  [...bad]
    .slice(0, 20)
    .map(([path, why]) => `${path} (${why})`)
    .join(", ");

/** Commits leftover work, leaving out copied, setup and forbidden files. */
export async function commitAll(s: State, message: string) {
  const wt = worktreeDir(s.name);
  const skip = [...s.copied, ...s.setupFiles, ...(await forbidden(s)).keys()];
  await git(wt, ["add", "-A"]);
  if (skip.length)
    await git(
      wt,
      ["--literal-pathspecs", "reset", "-q", "--pathspec-from-file=-", "--pathspec-file-nul"],
      skip.join("\0"),
    );
  if ((await gitTry(wt, ["diff", "--cached", "--quiet"])).code !== 0)
    await git(wt, ["commit", "--quiet", "--no-verify", "-m", message]);
}

/** Throws away what `setup` or `check` left behind. Only safe after commitAll. */
export async function discardNoise(s: State) {
  const wt = worktreeDir(s.name);
  await git(wt, ["reset", "--quiet", "--hard", "HEAD", "--"]);
  const own = new Set([...s.copied, ...s.setupFiles]);
  // A process just killed may hold a file for a moment on Windows.
  for (const p of await untracked(wt))
    if (!own.has(p)) rmSync(join(wt, p), { force: true, recursive: true, maxRetries: 10, retryDelay: 100 });
}

/** Files in the worktree that no commit has: changed, or new and neither copied, made by setup nor feature state. */
export async function uncommitted(s: State): Promise<string[]> {
  const wt = worktreeDir(s.name);
  const own = new Set([...s.copied, ...s.setupFiles]);
  return [
    ...zlist(await git(wt, ["diff", "-z", "--name-only", "--no-renames", "HEAD", "--"])),
    ...(await untracked(wt)).filter((p) => !own.has(p) && !isState(p)),
  ];
}

/** A killed git process leaves this behind. Only call while holding the feature lock. */
export async function clearIndexLock(wt: string) {
  rmSync(resolve(wt, (await git(wt, ["rev-parse", "--git-path", "index.lock"])).trim()), { force: true });
}

/** The last commit of the feature's branch. */
export const headOf = (s: State) => revParse(worktreeDir(s.name), refOf(s.name));

/** Whether the branch differs from a commit, by default the one it started from. */
export const hasChanges = async (s: State, since = s.baseSha) =>
  (await gitTry(worktreeDir(s.name), ["diff", "--quiet", since, refOf(s.name), "--"])).code !== 0;

/** Whether there is work on the branch, and with a change to finished work, some of it is new. */
export const hasNewWork = async (s: State) =>
  (await hasChanges(s)) && (!s.changedFrom || (await hasChanges(s, s.changedFrom)));

export const filesBetween = async (s: State, from: string, to: string) =>
  zlist(await git(worktreeDir(s.name), ["diff", "-z", "--name-only", "--no-renames", from, to, "--"]));

const nameStatus = async (s: State, since: string, files: string[] = []) => {
  const args = ["--literal-pathspecs", "diff", "--name-status", "--no-renames", since, refOf(s.name), "--", ...files];
  return (await git(worktreeDir(s.name), args)).trim();
};

/** Every file the branch changed since it started, as `git diff --name-status` has it. */
export const changedFiles = (s: State) => nameStatus(s, s.baseSha);

/** Which of the files of these tests were changed or deleted on the branch after them, in the same form. */
export const changesSince = async (s: State, tests: Tests | undefined) =>
  tests?.files.length ? nameStatus(s, tests.sha, tests.files) : ""; // without paths, git would list every file
