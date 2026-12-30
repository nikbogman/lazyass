// The last step: the pull request.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { read } from "../agents/files.ts";
import { checkSpec } from "../agents/parse.ts";
import { blocks, listFindings } from "../agents/prompt.ts";
import { screensBehind } from "../app-checks/map.ts";
import { appSection } from "../app-checks/verify.ts";
import { branchOf, describe, forbidden, headOf, refOf } from "../branch.ts";
import { git } from "../git.ts";
import { worktreeDir } from "../paths.ts";
import { bugSections } from "../recipes/bugfix.ts";
import { cleanupSections } from "../recipes/cleanup.ts";
import { lastReview } from "../recipes/review.ts";
import { load, recipeOf, type State, update } from "../state.ts";
import { baseFor, parentOf } from "./base.ts";
import { block, handoverFailure, Redirect } from "./end.ts";
import { gh, textFile } from "./pull-request.ts";
import { between, finishPublished } from "./steer.ts";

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
  const file = textFile(s.name);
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

/** Makes the pull request of the pushed branch, or brings the one it has up to date. */
async function openPullRequest(s: State, target: string, bodyFile: string): Promise<string> {
  const branch = branchOf(s.name);
  const run = (...args: string[]) => gh(worktreeDir(s.name), ["pr", ...args]);
  const urlIn = (r: { code: number; out: string }) => (r.code === 0 ? /https?:\/\/\S+/.exec(r.out)?.[0] : undefined);
  const text = ["--title", readFileSync(`${bodyFile}.title`, "utf8"), "--body-file", bodyFile];
  const made = await run("create", "--head", branch, "--base", target, ...text, ...(s.blocked ? ["--draft"] : []));
  const url = urlIn(made.code === 0 ? made : await run("view", branch, "--json", "url", "--jq", ".url"));
  if (!url) throw new Error(`gh pr create failed: ${made.err.trim() || made.out.trim()}`);
  if (made.code === 0) return url;
  // Published before: bring the text up to date, and out of draft once nothing is stuck.
  const edit = await run("edit", url, ...text, ...(s.from ? ["--base", target] : []));
  // Only this moves an open pull request to a new base. The state has that base already, so no later look would.
  if (s.from && edit.code !== 0) throw new Error(`gh pr edit failed: ${edit.err.trim() || edit.out.trim()}`);
  if (!s.blocked) await run("ready", url);
  return url;
}

async function publish(s: State): Promise<string> {
  const target = await targetOf(s);
  const bodyFile = await writePullRequest(s, target);
  const bad = await forbidden(s);
  // The other's commits come along with the push, and not all of them may be on GitHub.
  if (s.from) for (const [path, why] of await forbidden(s, target)) bad.set(path, why);
  if (bad.size) throw new Forbidden(describe(bad));
  // Push the exact commit that was just scanned.
  const sha = await headOf(s);
  await git(worktreeDir(s.name), ["push", "--quiet", "origin", `${sha}:${refOf(s.name)}`]);
  return openPullRequest(s, target, bodyFile);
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
    const failure = handoverFailure(s, e);
    return update(s, { status: "stuck", reason: s.blocked ? `${s.blocked}\n${failure}` : failure });
  }
  // A message sent while this was going on is handled before the feature counts as finished.
  await finishPublished(s, prUrl);
}
