// `lazyass clean`.
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { branchOf, git, gitTry, untracked, zlist } from "../git.ts";
import { exec } from "../process.ts";
import { home, isWhole, load, lock, messageOf, type State, update, worktreeDir } from "../state.ts";
import { revive } from "./shared.ts";
import { removeWorktree } from "./worktree.ts";

async function pullRequest(cwd: string, url: string): Promise<{ state: string; head: string }> {
  const gh = Bun.which("gh");
  if (!gh) throw new Error("gh is not on PATH");
  const r = await exec([gh, "pr", "view", url, "--json", "state,headRefOid"], {
    cwd,
    timeoutMs: 180_000,
  });
  if (r.code !== 0) throw new Error(`gh pr view failed: ${r.err.trim() || r.out.trim()}`);
  let pr: unknown;
  try {
    pr = JSON.parse(r.out);
  } catch {
    // refused below
  }
  if (pr && typeof pr === "object" && "state" in pr && "headRefOid" in pr) {
    const { state, headRefOid: head } = pr;
    if (typeof state === "string" && typeof head === "string" && /^[0-9a-f]{40,64}$/.test(head)) return { state, head };
  }
  throw new Error("gh pr view gave no state and head commit");
}

/** Whether a copied file is no longer the same as the project's own. */
function edited(copy: string, original: string): boolean {
  if (!existsSync(copy)) return false;
  return !existsSync(original) || !readFileSync(copy).equals(readFileSync(original));
}

/** Why removing the worktree and the branch would lose work, if it would. */
async function unsaved(s: State, merged: string): Promise<string | undefined> {
  const wt = worktreeDir(s.name);
  const tips = [
    (await gitTry(s.project, ["rev-parse", "-q", "--verify", `refs/heads/${branchOf(s.name)}`])).out.trim(),
  ];
  if (isWhole(s.name)) {
    const own = new Set([...s.copied, ...s.setupFiles]);
    const files = [
      ...zlist(await git(wt, ["diff", "-z", "--name-only", "--no-renames", "HEAD"])),
      ...(await untracked(wt)).filter((p) => !own.has(p) && !p.startsWith(".lazyass/")),
    ];
    for (const p of s.copied) if (edited(join(wt, p), join(s.project, p))) files.push(p);
    if (files.length)
      return `uncommitted files in ${wt}: ${files.slice(0, 3).join(", ")}${files.length > 3 ? ", ..." : ""}`;
    tips.push((await git(wt, ["rev-parse", "HEAD"])).trim()); // not on the branch, if the user checked out something else
  }
  for (const tip of new Set(tips)) {
    if (!tip || tip === merged) continue;
    // The pull request may have got commits elsewhere, such as GitHub's "Update branch".
    if ((await gitTry(s.project, ["cat-file", "-e", `${merged}^{commit}`])).code !== 0)
      await gitTry(s.project, ["fetch", "--quiet", "origin", merged]);
    if ((await gitTry(s.project, ["merge-base", "--is-ancestor", tip, merged])).code !== 0)
      return `branch ${branchOf(s.name)} has commits that are not in the merged pull request`;
  }
}

/** What removing a folder frees. A file with other hard links, as `bun install` makes them, frees nothing. */
function bytesIn(dir: string): number {
  let sum = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) sum += bytesIn(path);
    else {
      const { size, nlink } = lstatSync(path);
      if (nlink === 1) sum += size;
    }
  }
  return sum;
}

/** Returns the line to print, if any, and the bytes freed. */
async function cleanOne(name: string): Promise<{ line?: string; freed?: number }> {
  const eligible = () => {
    const s = load(name);
    if (!s?.prUrl || !(s.status === "done" || s.status === "stuck") || !existsSync(worktreeDir(name))) return;
    return { s, prUrl: s.prUrl };
  };
  if (!eligible()) return {};
  const skipped = (why: string) => ({ line: `[${name}] skipped: ${why}.` });
  const held = lock(name, 1000);
  if (!held) return skipped("it is running");
  try {
    const found = eligible();
    if (!found) return {};
    const { s, prUrl } = found;
    const pr = await pullRequest(s.project, prUrl);
    if (pr.state === "OPEN") return skipped("its pull request is still open");
    if (pr.state !== "MERGED")
      return skipped(`its pull request was closed without merging. To remove it: lazyass cancel ${name}`);
    const why = await unsaved(s, pr.head);
    if (why) return skipped(why);
    // Merged is delivered. And a stuck feature could be run again, which needs the worktree.
    if (s.status === "stuck") update(s, { status: "done", prUrl });
    let freed = 0;
    try {
      freed = bytesIn(worktreeDir(name));
    } catch {
      // only for the total
    }
    try {
      await removeWorktree(s);
    } catch (e) {
      return {
        line: `[${name}] not finished: ${messageOf(e)}. Close what uses ${worktreeDir(name)}, then: lazyass clean`,
      };
    }
    const branch = branchOf(name);
    const kept =
      (await gitTry(s.project, ["rev-parse", "-q", "--verify", `refs/heads/${branch}`])).code === 0 &&
      (await gitTry(s.project, ["branch", "-D", branch])).code !== 0;
    return {
      line: `[${name}] cleaned: the pull request is merged.${kept ? ` Branch ${branch} could not be deleted.` : ""}`,
      freed,
    };
  } finally {
    held.close();
  }
}

export async function clean(args: string[]) {
  parseArgs({ args, options: {} }); // refuses a name: this goes over all features
  revive();
  const dir = join(home(), "features");
  let said = false;
  let total: number | undefined;
  for (const name of existsSync(dir) ? readdirSync(dir).sort() : []) {
    const { line, freed } = await cleanOne(name).catch((e: unknown) => ({
      line: `[${name}] skipped: ${messageOf(e)}`,
      freed: undefined,
    }));
    if (line) console.log(line);
    said ||= !!line;
    if (freed !== undefined) total = (total ?? 0) + freed;
  }
  if (total !== undefined) console.log(`Freed ${total < 1e6 ? "less than 1" : Math.round(total / 1e6)} MB.`);
  else if (!said) console.log("Nothing to clean.");
}
