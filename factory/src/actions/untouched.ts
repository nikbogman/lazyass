// Whether the branch and the pull request of a feature are as its last run left them. Going on with them would lose
// something otherwise, or reach nobody.
import { branchOf, refOf, uncommitted } from "../branch.ts";
import { git, gitTry } from "../git.ts";
import { worktreeDir } from "../paths.ts";
import { pullRequest } from "../run/pull-request.ts";
import type { State } from "../state.ts";

/** `text`: the same as `why`, but without anything from outside, as in `ActionError`. */
export type Why = { why: string; text: string };
export const plain = (why: string): Why => ({ why, text: why });

export async function notOpen(s: State, prUrl: string): Promise<Why | undefined> {
  const { state } = await pullRequest(s.project, prUrl);
  if (state !== "OPEN") return plain(`its pull request is ${state === "MERGED" ? "merged" : "closed"}.`);
}

export async function notCheckedOut(s: State): Promise<Why | undefined> {
  const wt = worktreeDir(s.name);
  const branch = branchOf(s.name);
  if ((await gitTry(wt, ["symbolic-ref", "-q", "--short", "HEAD"])).out.trim() !== branch)
    return {
      why: `its worktree does not have ${branch} checked out: ${wt}`,
      text: `its worktree does not have ${branch} checked out.`,
    };
}

export async function notCommitted(s: State): Promise<Why | undefined> {
  const files = await uncommitted(s);
  if (files.length)
    return {
      why: `uncommitted files in ${worktreeDir(s.name)}: ${files.slice(0, 3).join(", ")}${files.length > 3 ? ", ..." : ""}`,
      text: "there are uncommitted files in its worktree. Commit or remove them.",
    };
}

export async function behindGitHub(s: State): Promise<Why | undefined> {
  const wt = worktreeDir(s.name);
  const branch = branchOf(s.name);
  // Fetches nothing: several may look at once, without the lock. A commit that is not here is one it lacks.
  const [sha] = (await git(wt, ["ls-remote", "origin", refOf(s.name)])).split("\t");
  if (!sha) throw new Error(`${branch} is not on GitHub.`);
  if ((await gitTry(wt, ["merge-base", "--is-ancestor", sha, "HEAD"])).code !== 0)
    return plain(`${branch} on GitHub has commits that the local branch lacks.`);
}
