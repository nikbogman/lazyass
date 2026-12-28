// The base of a feature that builds on another one, named with `--from`.
import { branchOf, gitTry } from "../git.ts";
import { load } from "../state.ts";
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
