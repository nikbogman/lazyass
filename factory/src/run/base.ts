// The base of a feature that builds on another one, named with `--from`.
import { baseOf, branchOf, git, gitTry, isAncestor } from "../git.ts";
import { load, type State } from "../state.ts";
import { pullRequest } from "./pull-request.ts";

/** The commit a new feature starts at when it builds on the feature `other`. Throws if it can't build on it. */
export async function startingPoint(other: string, project: string): Promise<string> {
  const s = load(other);
  if (!s) throw new Error(`there is no feature "${other}".`);
  if (s.project !== project) throw new Error(`"${other}" belongs to another project: ${s.project}`);
  if (s.status === "cancelled") throw new Error(`"${other}" is cancelled.`);
  if (s.prUrl) {
    const { state } = await pullRequest(project, s.prUrl);
    if (state === "MERGED") throw new Error(`"${other}" is already merged. Start without --from.`);
    if (state === "CLOSED") throw new Error(`the pull request of "${other}" is closed.`);
  }
  // No lock: a run holds it. An update saves the state before the branch moves and clears it after, so reading
  // the state on both sides of the branch sees one. Then the branch may hold conflict markers.
  const first = load(other);
  const head = await gitTry(project, ["rev-parse", "--verify", "-q", `refs/heads/${branchOf(other)}^{commit}`]);
  if (head.code !== 0) throw new Error(`"${other}" has no branch ${branchOf(other)} to start from.`);
  return first?.updating?.before ?? load(other)?.updating?.before ?? head.out.trim();
}

/** The feature whose branch is the base, if it is one: otherwise the base is the default branch already. */
export function parentOf(s: Pick<State, "from" | "base">): string | undefined {
  const prefix = branchOf("");
  if (s.from && s.base.startsWith(prefix)) return s.base.slice(prefix.length);
}

export type Base = {
  base: string;
  baseSha: string;
  /** The part of the old base that has landed in the new one. */
  on?: string;
  /** Why the branch has to be updated, whatever changed. */
  must?: string;
};

/** The branch of an open pull request, freshly fetched. It is never pushed. */
async function branchOnOrigin(project: string, name: string): Promise<Base> {
  const base = branchOf(name);
  const ref = `refs/remotes/origin/${base}`;
  await git(project, ["fetch", "--quiet", "origin", `+refs/heads/${base}:${ref}`]);
  return { base, baseSha: (await git(project, ["rev-parse", `${ref}^{commit}`])).trim() };
}

/** What `commit` shares with the head of a merged pull request, whose branch may be gone. */
async function landed(project: string, commit: string, head: string): Promise<string> {
  if ((await gitTry(project, ["cat-file", "-e", `${head}^{commit}`])).code !== 0)
    await git(project, ["fetch", "--quiet", "origin", head]);
  return (await git(project, ["merge-base", commit, head])).trim();
}

/**
 * Where the pull request goes to now, and the commit to update from. The default branch, or for a feature with
 * `--from` the other's branch while its pull request is open. Throws if that one has none, or a closed one.
 */
export async function baseFor(s: State): Promise<Base> {
  if (!s.from) return baseOf(s.project);
  const old = parentOf(s);
  let on = s.baseSha;
  let merged = false;
  let target: Base | undefined;
  // It may have been merged into the branch of a third feature.
  let name = old;
  while (name && !target) {
    const parent = load(name);
    if (!parent?.prUrl) throw new Error(`"${name}", which this builds on, has no pull request yet.`);
    const { state, head } = await pullRequest(s.project, parent.prUrl);
    if (state === "OPEN") target = await branchOnOrigin(s.project, name);
    else if (state !== "MERGED") throw new Error(`the pull request of "${name}", which this builds on, is closed.`);
    else {
      if (name === old) {
        on = await landed(s.project, s.baseSha, head);
        merged = true;
      }
      name = parentOf(parent);
    }
  }
  target ??= await baseOf(s.project);
  if (old && !merged && s.base === branchOf(s.from)) return target;

  // The old base has landed, now or in an earlier update.
  const { base, baseSha } = target;
  if (await isAncestor(s.project, on, baseSha)) return { base, baseSha, on };
  if (await isAncestor(s.project, baseSha, on)) return { base, baseSha: on, on };
  // A squash or rebase merge: git can't tell that the target has the old base's work. This commit says so.
  const message = `Merge ${s.base} into ${base}`;
  const args = ["commit-tree", `${baseSha}^{tree}`, "-p", on, "-p", baseSha, "-m", message];
  const commit = (await git(s.project, args)).trim();
  return { base, baseSha: commit, on, must: merged ? `${branchOf(old!)} was merged into ${base}` : undefined };
}
