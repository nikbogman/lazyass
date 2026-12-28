// The last step: the pull request.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, read } from "../agents/agents.ts";
import { checkSpec } from "../agents/parse.ts";
import { blocks, listFindings } from "../agents/prompt.ts";
import { screensBehind } from "../app-checks/map.ts";
import { appSection } from "../app-checks/verify.ts";
import { branchOf, forbidden, git, headOf } from "../git.ts";
import { exec } from "../process.ts";
import { bugSections } from "../recipes/bugfix.ts";
import { cleanupSections } from "../recipes/cleanup.ts";
import { lastReview } from "../recipes/feature.ts";
import { featureDir, messageOf, recipeOf, type State, update, worktreeDir } from "../state.ts";
import { block } from "./end.ts";
import { between, finish } from "./steer.ts";

async function updateSection(s: State) {
  if (!s.updated) return;
  const { main, builder, movedApp } = s.updated;
  const changed = !builder
    ? "No Builder had to change anything for it."
    : recipeOf(s) === "quick"
      ? "A Builder had to change something for it. Quick changes are not reviewed."
      : "A Builder had to change something for it, and it was reviewed again.";
  const moved = movedApp && s.app?.sha === movedApp && "report" in s.app && movedApp === (await headOf(s));
  return blocks(
    `## Updated from ${s.base}\nMerged \`${main.slice(0, 7)}\` into this branch. Setup and the checks ran on the merged code.\n${changed}`,
    moved && "The app was checked before the update.",
  );
}

async function writePullRequest(s: State) {
  const file = join(featureDir(s.name), "pr.md");
  if (existsSync(file)) return file;
  const spec = checkSpec(s.spec ?? "", s.request);
  const sections = "sections" in spec ? spec.sections : {};
  const log = ["log", "--reverse", "--no-merges", "--format=- %s", `${s.baseSha}..HEAD`];
  const commitList = (await git(worktreeDir(s.name), log)).trim();
  // Findings from before a change of direction say nothing about the work as it is now.
  const current = s.reviews.length > (s.roundsFrom ?? 0);
  const remaining = s.blocked && current ? lastReview(s).filter((f) => f.blocking) : [];
  const notes = current ? lastReview(s).filter((f) => !f.blocking) : [];
  const body = blocks(
    s.blocked && `## Stuck\n${s.blocked.split("\n")[0]}`, // never the check output: it may print secrets
    `## Goal\n${sections["Goal"] ?? "-"}`,
    ...(await bugSections(s)),
    ...(await cleanupSections(s)),
    s.plan && `## Tasks\n${s.plan.tasks.map((t, i) => `${i + 1}. ${t}`).join("\n")}`,
    `## What changed\n${[commitList, read(s, "progress.md").trim()].filter(Boolean).join("\n\n")}`,
    `## Assumptions\n${sections["Assumptions"] ?? "-"}`,
    `## Checks run\n${s.config.check.map((c) => `- \`${c}\``).join("\n")}\n${s.green ? "All passed." : "Not passing, or not finished."}`,
    s.reviews.length && `## Review\n${s.reviews.length} review round${s.reviews.length > 1 ? "s" : ""}.`,
    await appSection(s),
    await updateSection(s),
    remaining.length && `## Remaining blocking findings\n${listFindings(remaining)}`,
    notes.length && `## Notes from review\n${listFindings(notes)}`,
    s.config.preview && `## Preview\n\`${s.config.preview}\``,
    s.config.deploy && `## Deploy\n\`${s.config.deploy}\` (lazyass never runs this)`,
  );
  const line = (sections["Goal"] ?? `lazyass: ${s.name}`).split("\n")[0]!.replace(/^[-*\s]+/, "");
  const title = line.length <= 72 ? line : line.slice(0, 72).replace(/\s+\S*$/, "") + "...";
  writeFileSync(file + ".title", title);
  writeFileSync(file, body);
  return file;
}

async function publish(s: State): Promise<string> {
  const wt = worktreeDir(s.name);
  const branch = branchOf(s.name);
  const bodyFile = await writePullRequest(s);
  const bad = await forbidden(s);
  if (bad.size) throw new Forbidden(describe(bad));
  // Push the exact commit that was just scanned.
  const sha = await headOf(s);
  await git(wt, ["push", "--quiet", "origin", `${sha}:refs/heads/${branch}`]);
  const gh = Bun.which("gh");
  if (!gh) throw new Error("gh is not on PATH");
  const run = (args: string[]) => exec([gh, ...args], { cwd: wt, timeoutMs: 180_000 });
  const r = await run([
    "pr",
    "create",
    "--head",
    branch,
    "--base",
    s.base,
    "--title",
    readFileSync(bodyFile + ".title", "utf8"),
    "--body-file",
    bodyFile,
    ...(s.blocked ? ["--draft"] : []),
  ]);
  let url = /https?:\/\/\S+/.exec(r.out)?.[0];
  if (r.code !== 0) {
    const existing = await run(["pr", "view", branch, "--json", "url", "--jq", ".url"]);
    url = existing.code === 0 ? /https?:\/\/\S+/.exec(existing.out)?.[0] : undefined;
  }
  if (!url) throw new Error(`gh pr create failed: ${r.err.trim() || r.out.trim()}`);
  if (r.code !== 0) {
    // Published before: bring the text up to date, and out of draft once nothing is stuck.
    await run(["pr", "edit", url, "--title", readFileSync(bodyFile + ".title", "utf8"), "--body-file", bodyFile]);
    if (!s.blocked) await run(["pr", "ready", url]);
  }
  return url;
}

class Forbidden extends Error {}

export async function handover(s: State) {
  await between(s);
  s.mapDrift = await screensBehind(s);
  let prUrl: string;
  try {
    prUrl = await publish(s);
    update(s, { prUrl }); // a cancel from here on closes it
  } catch (e) {
    if (e instanceof Forbidden) block(s, `Forbidden files on the branch: ${e.message}. Nothing was pushed.`);
    const failure = `Handover failed: ${messageOf(e)}\nThe work is on branch ${branchOf(s.name)}. Fix the problem, then: lazyass resume ${s.name}`;
    return update(s, { status: "stuck", reason: s.blocked ? `${s.blocked}\n${failure}` : failure });
  }
  // A message sent while this was going on is handled before the feature counts as finished.
  await finish(s, () => (s.blocked ? { status: "stuck", reason: s.blocked } : { status: "done", prUrl }));
}
