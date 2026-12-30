// The base of a feature that builds on another one, named with `--from`.
import { branchOf } from "../branch.ts";
import { ActionError } from "../errors.ts";
import { baseOf, git, gitTry, isAncestor } from "../git.ts";
import { load, type State } from "../state.ts";
import { mergedInto, pullRequest } from "./pull-request.ts";

/** The commit a new feature starts at when it builds on the feature `other`. Throws if it can't build on it. */
export async function startingPoint(other: string, project: string): Promise<string> {
  const s = load(other);
  if (!s) throw new ActionError("not_allowed", `there is no feature "${other}".`);
  if (s.project !== project)
    throw new ActionError("not_allowed", `"${other}" belongs to another project.`, {
      full: `"${other}" belongs to another project: ${s.project}`,
    });
  if (s.status === "cancelled") throw new ActionError("not_allowed", `"${other}" is cancelled.`);
  if (s.prUrl) {
    const { state } = await pullRequest(project, s.prUrl);
    if (state === "MERGED") throw new ActionError("not_allowed", `"${other}" is already merged. Start without --from.`);
    if (state === "CLOSED") throw new ActionError("not_allowed", `the pull request of "${other}" is closed.`);
  }
  // No lock: a run holds it. An update saves the state before the branch moves and clears it after, so reading
  // the state on both sides of the branch sees one. Then the branch may hold conflict markers.
  const first = load(other);
  const head = await gitTry(project, ["rev-parse", "--verify", "-q", `refs/heads/${branchOf(other)}^{commit}`]);
  if (head.code !== 0)
    throw new ActionError("not_allowed", `"${other}" has no branch ${branchOf(other)} to start from.`);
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

const known = async (project: string, commit: string) =>
  (await gitTry(project, ["cat-file", "-e", `${commit}^{commit}`])).code === 0;

/** The head of a merged pull request, whose branch may be gone. */
async function fetchHead(project: string, head: string) {
  if (!(await known(project, head))) await git(project, ["fetch", "--quiet", "origin", head]);
}

/** What `commit` shares with the head of a merged pull request. */
async function landed(project: string, commit: string, head: string): Promise<string> {
  await fetchHead(project, head);
  return (await git(project, ["merge-base", commit, head])).trim();
}

/** A merged pull request on the way to the target. */
type Link = { name: string; into: string; commit?: string; head: string };

/** Whether `commit` has the work of the link: what it became where it was merged, or its own last commit. */
async function contains(project: string, commit: string, link: Link): Promise<boolean> {
  for (const work of [link.commit, link.head])
    if (work && (await known(project, work)) && (await isAncestor(project, work, commit))) return true;
  return false;
}

/**
 * Throws unless the target has the work of the first link: it is there itself, or it was in the next pull request
 * when that one was merged, and so on.
 */
async function checkArrived(project: string, links: Link[], target: Base) {
  for (const [i, link] of links.entries()) {
    if (await contains(project, target.baseSha, link)) return;
    const next = links[i + 1];
    if (next) {
      await fetchHead(project, next.head);
      if (await contains(project, next.head, link)) continue;
    }
    throw new ActionError(
      "not_allowed",
      `"${link.name}", which this builds on, was merged, but the branch this goes to lacks its work.`,
      {
        full: `"${link.name}", which this builds on, was merged into ${link.into}, but ${target.base} lacks its work.`,
      },
    );
  }
}

/**
 * Where the pull request goes to now, and the commit to update from. The default branch, or for a feature with
 * `--from` the other's branch while its pull request is open. Throws if that one has none, or a closed one, or if
 * the other was merged and the target lacks its work.
 */
export async function baseFor(s: State): Promise<Base> {
  if (!s.from) return baseOf(s.project);
  const old = parentOf(s);
  let on = s.baseSha;
  const links: Link[] = [];
  const visited = new Set([s.name]);
  let target: Base | undefined;
  // It may have been merged into the branch of a third feature.
  let name = old;
  while (name && !target) {
    const parent = load(name);
    if (!parent?.prUrl)
      throw new ActionError("not_allowed", `"${name}", which this builds on, has no pull request yet.`);
    const { state, head } = await pullRequest(s.project, parent.prUrl);
    if (state === "OPEN") target = await branchOnOrigin(s.project, name);
    else if (state !== "MERGED")
      throw new ActionError("not_allowed", `the pull request of "${name}", which this builds on, is closed.`);
    else {
      if (name === old) on = await landed(s.project, s.baseSha, head);
      // GitHub knows where it really went: the state doesn't hear of a pull request that was moved.
      const { into, commit } = await mergedInto(s.project, parent.prUrl);
      links.push({ name, into, commit, head });
      visited.add(name);
      const next = into.startsWith(branchOf("")) ? into.slice(branchOf("").length) : undefined;
      name = next && !visited.has(next) && load(next)?.project === s.project ? next : undefined;
    }
  }
  target ??= await baseOf(s.project);
  await checkArrived(s.project, links, target);
  const merged = links.length > 0;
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
