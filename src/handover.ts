// How a feature ends: stuck, or a pull request.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, read } from "./agents.ts";
import { branchOf, forbidden, git, hasChanges } from "./git.ts";
import { checkSpec } from "./parse.ts";
import { exec, featureDir, type Finding, save, type State, worktreeDir } from "./state.ts";

/** Stuck with nothing pushed. */
export function block(s: State, reason: string): false {
  Object.assign(s, { status: "stuck", phase: "blocked", reason });
  save(s);
  return false;
}

/** Stuck; keeps any work as a draft pull request. */
export async function stuck(s: State, reason: string) {
  if (!(await hasChanges(s))) return void block(s, reason);
  s.blocked = reason;
  s.phase = "handover";
  save(s);
  await handover(s);
}

/** What the last review said. Each review repeats the earlier notes that still hold. */
export const lastNotes = (s: State) => (s.reviews.at(-1) ?? []).filter((f) => !f.blocking);

export const listFindings = (findings: Finding[]) => findings.map((f) => `### ${f.id}: ${f.title}\n${f.body}`).join("\n\n");

function writePullRequest(s: State) {
  const file = join(featureDir(s.name), "pr.md");
  if (existsSync(file)) return file;
  const spec = checkSpec(s.spec ?? "", s.request);
  const sections = "sections" in spec ? spec.sections : {};
  const commitList = Bun.spawnSync(["git", "log", "--reverse", "--format=- %s", `${s.baseSha}..HEAD`], { cwd: worktreeDir(s.name), windowsHide: true })
    .stdout.toString().trim();
  const remaining = s.blocked ? (s.reviews.at(-1) ?? []).filter((f) => f.blocking) : [];
  const notes = lastNotes(s);
  const body = [
    s.blocked && `## Stuck\n${s.blocked.split("\n")[0]}`, // never the check output: it may print secrets
    `## Goal\n${sections["Goal"] ?? "-"}`,
    s.plan && `## Tasks\n${s.plan.tasks.map((t, i) => `${i + 1}. ${t}`).join("\n")}`,
    `## What changed\n${[commitList, read(s, "progress.md").trim()].filter(Boolean).join("\n\n")}`,
    `## Assumptions\n${sections["Assumptions"] ?? "-"}`,
    `## Checks run\n${s.config.check.map((c) => `- \`${c}\``).join("\n")}\n${s.green ? "All passed." : "Not passing, or not finished."}`,
    s.reviews.length && `## Review\n${s.reviews.length} review round${s.reviews.length > 1 ? "s" : ""}.`,
    remaining.length && `## Remaining blocking findings\n${listFindings(remaining)}`,
    notes.length && `## Notes from review\n${listFindings(notes)}`,
    s.config.preview && `## Preview\n\`${s.config.preview}\``,
    s.config.deploy && `## Deploy\n\`${s.config.deploy}\` (lazyass never runs this)`,
  ].filter(Boolean).join("\n\n");
  const line = (sections["Goal"] ?? `lazyass: ${s.name}`).split("\n")[0]!.replace(/^[-*\s]+/, "");
  const title = line.length <= 72 ? line : line.slice(0, 72).replace(/\s+\S*$/, "") + "...";
  writeFileSync(file + ".title", title);
  writeFileSync(file, body);
  return file;
}

async function publish(s: State): Promise<string> {
  const wt = worktreeDir(s.name);
  const branch = branchOf(s.name);
  const bodyFile = writePullRequest(s);
  const bad = await forbidden(s);
  if (bad.size) throw new Forbidden(describe(bad));
  // Push the exact commit that was just scanned.
  const sha = (await git(wt, ["rev-parse", `refs/heads/${branch}`])).trim();
  await git(wt, ["push", "--quiet", "origin", `${sha}:refs/heads/${branch}`]);
  const gh = Bun.which("gh");
  if (!gh) throw new Error("gh is not on PATH");
  const run = (args: string[]) => exec([gh, ...args], { cwd: wt, timeoutMs: 180_000 });
  const r = await run([
    "pr", "create", "--head", branch, "--base", s.base,
    "--title", readFileSync(bodyFile + ".title", "utf8"), "--body-file", bodyFile,
    ...(s.blocked ? ["--draft"] : []),
  ]);
  let url = /https?:\/\/\S+/.exec(r.out)?.[0];
  if (r.code !== 0) {
    const existing = await run(["pr", "view", branch, "--json", "url", "--jq", ".url"]);
    url = existing.code === 0 ? /https?:\/\/\S+/.exec(existing.out)?.[0] : undefined;
    if (!url) throw new Error(`gh pr create failed: ${r.err.trim() || r.out.trim()}`);
  }
  return url!;
}

class Forbidden extends Error {}

export async function handover(s: State) {
  try {
    s.prUrl = await publish(s);
    s.status = s.blocked ? "stuck" : "done";
    s.reason = s.blocked;
  } catch (e: any) {
    if (e instanceof Forbidden) return void block(s, `Forbidden files on the branch: ${e.message}. Nothing was pushed.`);
    s.status = "stuck";
    s.reason = [s.blocked, `Handover failed: ${e.message}\nThe work is on branch ${branchOf(s.name)}. Fix the problem, then: lazyass run ${s.name}`]
      .filter(Boolean).join("\n");
  }
  save(s);
}
