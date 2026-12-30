// A feature's pull request: its text on this computer, and what GitHub says about it.
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { branchOf, hasChanges } from "../branch.ts";
import { ActionError, messageOf } from "../errors.ts";
import { isTable, isText } from "../guards.ts";
import { featureDir, worktreeDir } from "../paths.ts";
import { exec } from "../process.ts";
import { knownReason } from "../reason.ts";
import { MAYBE_READY, type State, STILL_READY } from "../state.ts";

/** Its text. The title is next to it, in `<file>.title`. */
export const textFile = (name: string) => join(featureDir(name), "pr.md");

/** What it says is no longer right: it is written again. */
export function dropText(name: string) {
  for (const file of [textFile(name), `${textFile(name)}.title`]) rmSync(file, { force: true });
}

export async function gh(cwd: string, args: string[]) {
  const bin = Bun.which("gh");
  if (!bin) throw new ActionError("failed", "gh is not on PATH");
  return exec([bin, ...args], { cwd, timeoutMs: 180_000 });
}

const failed = (full: string) =>
  new ActionError(
    "failed",
    "GitHub could not be asked about the pull request. Check your connection, or log in with: gh auth login",
    { full },
  );

/** Makes it a draft, or ready to be merged. It may be so already. */
export async function setDraft(cwd: string, url: string, isDraft: boolean) {
  const r = await gh(cwd, ["pr", "ready", url, ...(isDraft ? ["--undo"] : [])]);
  if (r.code !== 0) throw new Error(`gh pr ready failed: ${r.err.trim() || r.out.trim()}`);
}

/** Makes it a draft. Returns the line for the reason if that can't be: not every project on GitHub has drafts. */
export async function makeDraft(cwd: string, url: string): Promise<string | undefined> {
  try {
    await setDraft(cwd, url, true);
  } catch (e) {
    console.error(e);
    // Whether GitHub refused it, or never heard of it.
    const { isDraft } = await view(cwd, url, "isDraft").catch(() => ({ isDraft: undefined }));
    if (isDraft === true) return;
    return isDraft === false ? STILL_READY : MAYBE_READY;
  }
}

/**
 * The reason when the pull request was merged or closed before the last change was in it. `LEFT_OUT` knows it by its start.
 * `head`: the last commit of the pull request. The branch may have nothing that this lacks.
 */
export async function leftOut(s: State, state: string, head: string | undefined): Promise<string> {
  const said = `Its pull request was ${state === "MERGED" ? "merged" : "closed"} without the last change.`;
  if (head && !(await hasChanges(s, head))) return said;
  return `${said} What was done for it is on the branch ${branchOf(s.name)}.`;
}

/**
 * A change to it got stuck, and nothing of that was pushed: its text says so above what it said before. Only words from
 * reason.ts, as the reason may hold what must not be pushed. Returns the reason for the user.
 */
export async function markStuck(s: State, url: string, reason: string): Promise<string> {
  const wt = worktreeDir(s.name);
  const { state, body, headRefOid: head } = await view(wt, url, "state,body,headRefOid");
  if (isText(state) && state !== "OPEN") return leftOut(s, state, isCommit(head) ? head : undefined);
  const line = await makeDraft(wt, url);
  const all = line ? `${reason}\n${line}` : reason;
  if (!isText(body)) return all; // GitHub gave no text to add to, and the one it has must not be lost
  const why = knownReason(reason) ?? "The computer it ran on has the reason.";
  const before = body.replace(/^## Stuck\r?\n.*(\r?\n)*/, "");
  // Not `textFile`: that one is taken for the finished text if this is killed here.
  const file = join(featureDir(s.name), "pr-stuck.md");
  writeFileSync(file, `## Stuck\nThe last change is not in here. ${why}\n\n${before}`);
  const r = await gh(wt, ["pr", "edit", url, "--body-file", file]);
  if (r.code !== 0) console.error(`gh pr edit failed: ${r.err.trim() || r.out.trim()}`);
  return all;
}

/** `gh pr view`. Without a usable answer it has no fields, which the caller refuses. */
async function view(cwd: string, url: string, fields: string): Promise<Record<string, unknown>> {
  const r = await gh(cwd, ["pr", "view", url, "--json", fields]);
  if (r.code !== 0) throw failed(`gh pr view failed: ${r.err.trim() || r.out.trim()}`);
  try {
    const answer: unknown = JSON.parse(r.out);
    return isTable(answer) ? answer : {};
  } catch {
    return {};
  }
}

const isCommit = (v: unknown): v is string => isText(v) && /^[0-9a-f]{40,64}$/.test(v);

export async function pullRequest(cwd: string, url: string): Promise<{ state: string; head: string }> {
  const { state, headRefOid: head } = await view(cwd, url, "state,headRefOid");
  if (isText(state) && isCommit(head)) return { state, head };
  throw failed("gh pr view gave no state and head commit");
}

/**
 * The branch a merged pull request really went into, and the commit it became there: the merge commit, the squash
 * commit or the last rebased one, if GitHub names one.
 */
export async function mergedInto(cwd: string, url: string): Promise<{ into: string; commit?: string }> {
  const { baseRefName: into, mergeCommit: merge } = await view(cwd, url, "baseRefName,mergeCommit");
  if (isText(into) && into) {
    if (merge === null) return { into };
    if (isTable(merge) && isCommit(merge.oid)) return { into, commit: merge.oid };
  }
  throw failed("gh pr view gave no base branch and merge commit");
}

/** When a merged pull request was merged, in milliseconds. */
export async function mergedAt(cwd: string, url: string): Promise<number> {
  const pr = await view(cwd, url, "mergedAt");
  const time = isText(pr.mergedAt) ? Date.parse(pr.mergedAt) : NaN;
  if (Number.isNaN(time)) throw failed("gh pr view gave no time of the merge");
  return time;
}

/** The reason when the pull request can't be made. */
export const handoverFailure = (s: State, e: unknown) =>
  `Handover failed: ${messageOf(e)}\nThe work is on branch ${branchOf(s.name)}. Fix the problem, then: lazyass resume ${s.name}`;
