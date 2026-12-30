// The last step: the pull request.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, read } from "../agents/agents.ts";
import { checkSpec } from "../agents/parse.ts";
import { blocks, listFindings } from "../agents/prompt.ts";
import { screensBehind } from "../app-checks/map.ts";
import { appSection } from "../app-checks/verify.ts";
import { branchOf, forbidden, headOf } from "../branch.ts";
import { messageOf } from "../errors.ts";
import { git } from "../git.ts";
import { featureDir, worktreeDir } from "../paths.ts";
import { exec } from "../process.ts";
import { bugSections } from "../recipes/bugfix.ts";
import { cleanupSections } from "../recipes/cleanup.ts";
import { lastReview } from "../recipes/feature.ts";
import { load, recipeOf, type State, update } from "../state.ts";
import { baseFor, parentOf } from "./base.ts";
import { block, Redirect } from "./end.ts";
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
    `## Updated from ${s.updated.base ?? s.base}\nMerged \`${main.slice(0, 7)}\` into this branch. Setup and the checks ran on the merged code.\n${changed}`,
    moved && "The app was checked before the update.",
  );
}

/** What the text says about the feature this one builds on, for a pull request into `target`. */
function buildsOn(s: State, target: string) {
  const open = parentOf({ from: s.from, base: target });
  return blocks(
    open &&
      `## Builds on\nThis builds on the feature \`${open}\`: ${load(open)?.prUrl}\nThat pull request has to be merged first.`,
    // Only a stuck one: any other is updated before its pull request.
    target !== s.base &&
      `## Built on a merged feature\n\`${parentOf(s)}\` was merged, and this stuck work was not updated. The diff may also show the work of that feature.`,
  );
}

async function writePullRequest(s: State, target: string) {
  const file = join(featureDir(s.name), "pr.md");
  // With `--from` the base may have changed since it was written.
  if (!s.from && existsSync(file)) return file;
  const spec = checkSpec(s.spec ?? "", s.request);
  const sections = "sections" in spec ? spec.sections : {};
  const log = ["log", "--reverse", "--no-merges", "--format=- %s", `${s.baseSha}..HEAD`, "--"];
  const commitList = (await git(worktreeDir(s.name), log)).trim();
  // Findings from before a change of direction say nothing about the work as it is now.
  const current = s.reviews.length > (s.roundsFrom ?? 0);
  const remaining = s.blocked && current ? lastReview(s).filter((f) => f.blocking) : [];
  const notes = current ? lastReview(s).filter((f) => !f.blocking) : [];
  const body = blocks(
    s.blocked && `## Stuck\n${s.blocked.split("\n")[0]}`, // never the check output: it may print secrets
    buildsOn(s, target),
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

/**
 * The branch the pull request goes to. A base that changed since the last look sends the run back to look again,
 * but stuck work is not updated: only its draft goes to the new one.
 */
async function targetOf(s: State) {
  if (!parentOf(s)) return s.base;
  const { base } = await baseFor(s);
  if (base === s.base || s.blocked) return base;
  update(s, { phase: "update" });
  throw new Redirect();
}

async function publish(s: State): Promise<string> {
  const wt = worktreeDir(s.name);
  const branch = branchOf(s.name);
  const target = await targetOf(s);
  const bodyFile = await writePullRequest(s, target);
  const bad = await forbidden(s);
  // The other's commits come along with the push, and not all of them may be on GitHub.
  if (s.from) for (const [path, why] of await forbidden(s, target)) bad.set(path, why);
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
    target,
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
    const title = readFileSync(bodyFile + ".title", "utf8");
    const base = s.from ? ["--base", target] : [];
    const edit = await run(["pr", "edit", url, "--title", title, "--body-file", bodyFile, ...base]);
    // Only this moves an open pull request to a new base. The state has that base already, so no later look would.
    if (s.from && edit.code !== 0) throw new Error(`gh pr edit failed: ${edit.err.trim() || edit.out.trim()}`);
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
    if (e instanceof Redirect) throw e;
    if (e instanceof Forbidden) block(s, `Forbidden files on the branch: ${e.message}. Nothing was pushed.`);
    const failure = `Handover failed: ${messageOf(e)}\nThe work is on branch ${branchOf(s.name)}. Fix the problem, then: lazyass resume ${s.name}`;
    return update(s, { status: "stuck", reason: s.blocked ? `${s.blocked}\n${failure}` : failure });
  }
  // A message sent while this was going on is handled before the feature counts as finished.
  await finish(s, () => (s.blocked ? { status: "stuck", reason: s.blocked } : { status: "done", prUrl }));
}
