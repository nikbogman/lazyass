// The last step: the pull request.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { read } from "../agents/files.ts";
import { sectionsOf } from "../agents/parse.ts";
import { blocks, listFindings } from "../agents/prompt.ts";
import { screensBehind } from "../app-checks/map.ts";
import { appSection } from "../app-checks/verify.ts";
import { branchOf, forbidden, hasNewWork, headOf, listForbidden, refOf } from "../branch.ts";
import { git } from "../git.ts";
import { worktreeDir } from "../paths.ts";
import { bugSections } from "../recipes/bugfix.ts";
import { cleanupSections } from "../recipes/cleanup.ts";
import { lastReview, load, NO_DRAFT, recipeOf, type State, update, withoutDraft } from "../state.ts";
import { baseFor, parentOf } from "./base.ts";
import { block, Halt, Redirect } from "./end.ts";
import { gh, handoverFailure, leftOut, makeDraft, pullRequest, setDraft, textFile } from "./pull-request.ts";
import { between, finishPublished, quiet } from "./steer.ts";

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
  const sections = sectionsOf(s);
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
  const short = line.length <= 72 ? line : line.slice(0, 72).replace(/\s+\S*$/, "") + "...";
  writeFileSync(file + ".title", s.title ?? short);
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

/** `line`: what the reason has to say if it is not the draft it should be. Only then there may be no `prUrl`. */
type Published = { prUrl: string; line?: string } | { prUrl?: undefined; line: string };

/** Makes the pull request of the pushed branch, or brings the one it has up to date. */
async function openPullRequest(s: State, target: string, bodyFile: string): Promise<Published> {
  const branch = branchOf(s.name);
  const run = (...args: string[]) => gh(worktreeDir(s.name), ["pr", ...args]);
  const urlIn = (r: { code: number; out: string }) => (r.code === 0 ? /https?:\/\/\S+/.exec(r.out)?.[0] : undefined);
  const text = ["--title", readFileSync(`${bodyFile}.title`, "utf8"), "--body-file", bodyFile];
  let url = s.prUrl; // then never `create`: once that one is merged, it would make a second one
  if (!url) {
    const made = await run("create", "--head", branch, "--base", target, ...text, ...(s.blocked ? ["--draft"] : []));
    url = urlIn(made.code === 0 ? made : await run("view", branch, "--json", "url", "--jq", ".url"));
    // Never a ready one for stuck work.
    if (!url && s.blocked && /draft pull requests are not supported/i.test(made.err)) return { line: NO_DRAFT };
    if (!url) throw new Error(`gh pr create failed: ${made.err.trim() || made.out.trim()}`);
    if (made.code === 0) return { prUrl: url };
  }
  // Published before: bring the text up to date, and make it a draft only if something is stuck. With `--from` nothing
  // else moves it to a new base: the state has that base already, so no later look would.
  const edit = await run("edit", url, ...text, ...(s.from ? ["--base", target] : []));
  if (edit.code !== 0) throw new Error(`gh pr edit failed: ${edit.err.trim() || edit.out.trim()}`);
  if (s.blocked) return { prUrl: url, line: await makeDraft(worktreeDir(s.name), url) };
  await setDraft(worktreeDir(s.name), url, false);
  return { prUrl: url };
}

/**
 * Whether its pull request was merged or closed with all of the work in it. Without the last of it the feature is stuck:
 * a push would reach nobody, or need a second pull request.
 */
async function isOver(s: State, url: string, sha: string): Promise<boolean> {
  const { state, head } = await pullRequest(s.project, url);
  if (state === "OPEN") return false;
  if (head === sha && !s.blocked) return true;
  return block(s, await leftOut(s, state, head));
}

async function publish(s: State): Promise<Published> {
  const target = await targetOf(s);
  const bodyFile = await writePullRequest(s, target);
  const bad = await forbidden(s);
  // The other's commits come along with the push, and not all of them may be on GitHub.
  if (s.from) for (const [path, why] of await forbidden(s, target)) bad.set(path, why);
  if (bad.size) block(s, `Forbidden files on the branch: ${listForbidden(bad)}. Nothing was pushed.`);
  // Push the exact commit that was just scanned.
  const sha = await headOf(s);
  const { prUrl } = s;
  if (prUrl) {
    if (await isOver(s, prUrl, sha)) return { prUrl };
    if (s.blocked) await makeDraft(worktreeDir(s.name), prUrl); // before anybody could merge what is stuck
  }
  await git(worktreeDir(s.name), ["push", "--quiet", "origin", `${sha}:${refOf(s.name)}`]);
  // It may have been merged just before the push came.
  if (prUrl && (await isOver(s, prUrl, sha))) return { prUrl };
  return openPullRequest(s, target, bodyFile);
}

export async function handover(s: State) {
  await between(s);
  s.mapDrift = await screensBehind(s);
  let published: Published;
  try {
    published = await publish(s);
    const { prUrl, line } = published;
    const blocked = s.blocked && [withoutDraft(s.blocked).why, line].filter(Boolean).join("\n");
    // From here on it is stuck work like any other: putting it back as it was is work too.
    const changedFrom = s.blocked && (await hasNewWork(s)) ? undefined : s.changedFrom;
    update(s, { prUrl, blocked, changedFrom, finished: !blocked }); // a cancel from here on closes it
  } catch (e) {
    if (e instanceof Redirect || e instanceof Halt) throw e;
    const failure = handoverFailure(s, e);
    await quiet();
    return update(s, { status: "stuck", reason: s.blocked ? `${s.blocked}\n${failure}` : failure });
  }
  // A message sent while this was going on is handled before the feature counts as finished.
  await finishPublished(s, published.prUrl);
}
