// What GitHub says about a feature's pull request.
import { ActionError } from "../errors.ts";
import { isTable, isText } from "../guards.ts";
import { exec } from "../process.ts";

const failed = (full: string) =>
  new ActionError(
    "failed",
    "GitHub could not be asked about the pull request. Check your connection, or log in with: gh auth login",
    { full },
  );

/** `gh pr view`, parsed as JSON but not checked yet. */
async function view(cwd: string, url: string, fields: string): Promise<unknown> {
  const gh = Bun.which("gh");
  if (!gh) throw new ActionError("failed", "gh is not on PATH");
  const r = await exec([gh, "pr", "view", url, "--json", fields], {
    cwd,
    timeoutMs: 180_000,
  });
  if (r.code !== 0) throw failed(`gh pr view failed: ${r.err.trim() || r.out.trim()}`);
  try {
    return JSON.parse(r.out);
  } catch {
    return undefined; // refused by the caller
  }
}

const isCommit = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{40,64}$/.test(v);

export async function pullRequest(cwd: string, url: string): Promise<{ state: string; head: string }> {
  const pr = await view(cwd, url, "state,headRefOid");
  if (pr && typeof pr === "object" && "state" in pr && "headRefOid" in pr) {
    const { state, headRefOid: head } = pr;
    if (typeof state === "string" && isCommit(head)) return { state, head };
  }
  throw failed("gh pr view gave no state and head commit");
}

/**
 * The branch a merged pull request really went into, and the commit it became there: the merge commit, the squash
 * commit or the last rebased one, if GitHub names one.
 */
export async function mergedInto(cwd: string, url: string): Promise<{ into: string; commit?: string }> {
  const pr = await view(cwd, url, "baseRefName,mergeCommit");
  if (pr && typeof pr === "object" && "baseRefName" in pr && "mergeCommit" in pr) {
    const { baseRefName: into, mergeCommit: merge } = pr;
    if (typeof into === "string" && into) {
      if (merge === null) return { into };
      if (typeof merge === "object" && "oid" in merge && isCommit(merge.oid)) return { into, commit: merge.oid };
    }
  }
  throw failed("gh pr view gave no base branch and merge commit");
}

/** When a merged pull request was merged, in milliseconds. */
export async function mergedAt(cwd: string, url: string): Promise<number> {
  const pr = await view(cwd, url, "mergedAt");
  const time = isTable(pr) && isText(pr.mergedAt) ? Date.parse(pr.mergedAt) : NaN;
  if (Number.isNaN(time)) throw failed("gh pr view gave no time of the merge");
  return time;
}
