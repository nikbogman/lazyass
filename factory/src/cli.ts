#!/usr/bin/env bun
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { REPO, ROOT } from "./agents.ts";
import { launch, pause, resume, steer, takeLock, userWords } from "./commands.ts";
import { baseOf, branchOf, clearIndexLock, commitAll, discardNoise, git, gitTry, loadConfig } from "./git.ts";
import { mapCheck, mapStatus } from "./map.ts";
import { run } from "./run.ts";
import {
  alive,
  exec,
  featureDir,
  home,
  load,
  logPath,
  type Recipe,
  RECIPES,
  save,
  type State,
  step,
  worktreeDir,
} from "./state.ts";
import { messageText, pauseFile, pending } from "./steer.ts";
import { hasScreenshots, screenshotDir } from "./verify.ts";

const USAGE = `lazyass start [--name <short-name>] [--project <name|path>] [--context <text>] [--recipe ${RECIPES.join("|")}] <request words | ->
lazyass status [name] [--wait]
lazyass steer <name> [--wait] <words | ->
lazyass pause <name> [--now]
lazyass resume <name>
lazyass cancel <name>
lazyass map [--project <name|path>]
lazyass map check [--project <name|path>] [file.md ...]
lazyass install`;

const NAME = /^(?!(con|prn|aux|nul|com\d|lpt\d)$)[a-z0-9][a-z0-9-]{0,49}$/;

function checkName(name: string | undefined): string {
  if (!name || !NAME.test(name))
    throw new Error(`Invalid feature name "${name ?? ""}": use a-z, 0-9 and "-", up to 50 characters.`);
  return name;
}

function existing(name: string | undefined): State {
  const s = load(checkName(name));
  if (!s) throw new Error(`[${name}] no such feature.`);
  return s;
}

async function projectRoot(arg: string | undefined): Promise<string> {
  let dir = process.cwd();
  if (arg) {
    const sibling = join(dirname(REPO), arg);
    dir = !/[\\/]|^\./.test(arg) && existsSync(sibling) ? sibling : resolve(arg);
    if (!existsSync(dir) || !statSync(dir).isDirectory())
      throw new Error(`No project "${arg}": not a folder, and not next to lazyass.`);
  }
  const r = await gitTry(dir, ["rev-parse", "--show-toplevel"]);
  if (r.code !== 0) throw new Error(`${dir} is not in a git repository. Name the project with --project.`);
  return resolve(r.out.trim());
}

async function start(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      name: { type: "string" },
      project: { type: "string" },
      context: { type: "string" },
      recipe: { type: "string" },
    },
  });
  const forced = values.recipe as Recipe | undefined;
  if (forced !== undefined && !RECIPES.includes(forced))
    throw new Error(`No recipe "${forced}": ${RECIPES.join(", ")}.`);
  const request = await userWords(positionals);
  if (!request) throw new Error(`What should be done?\n${USAGE}`);
  const project = await projectRoot(values.project);
  const config = loadConfig(project);
  const name = checkName(
    values.name ??
      request
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .slice(0, 40)
        .replace(/^-+|-+$/g, ""),
  );

  const duplicate = () => new Error(`[${name}] already exists. Pick another --name.`);
  mkdirSync(join(home(), "features"), { recursive: true });
  try {
    mkdirSync(featureDir(name)); // claims the name
  } catch (e: any) {
    throw e.code === "EEXIST" ? duplicate() : e;
  }
  const wt = worktreeDir(name);
  let added = false;
  try {
    const { base, baseSha } = await baseOf(project);
    for (const ref of [`refs/heads/${branchOf(name)}`, `refs/remotes/origin/${branchOf(name)}`])
      if ((await gitTry(project, ["rev-parse", "--verify", "-q", ref])).code === 0) throw duplicate();
    mkdirSync(dirname(wt), { recursive: true });
    await git(project, ["worktree", "add", "--quiet", "-b", branchOf(name), wt, baseSha]);
    added = true;
    const context = values.context?.trim() ?? "";
    mkdirSync(join(wt, ".lazyass"), { recursive: true });
    writeFileSync(join(wt, ".lazyass", ".gitignore"), "*\n"); // the folder ignores itself: feature state stays on this machine
    writeFileSync(
      join(wt, ".lazyass", "request.md"),
      `# Request\n\n${request}\n` + (context ? `\n# Context from the chat (not the user's words)\n\n${context}\n` : ""),
    );
    save({
      name,
      project,
      config,
      request,
      context,
      base,
      baseSha,
      status: "running",
      phase: "dispatch",
      forced,
      reviews: [],
      task: 0,
      fixed: 0,
      attempts: 0,
      copied: [],
      setupFiles: [],
      spawnedAt: Date.now(),
    });
  } catch (e) {
    if (added) {
      await gitTry(project, ["worktree", "remove", "--force", wt]);
      await gitTry(project, ["branch", "-D", branchOf(name)]);
    }
    rmSync(featureDir(name), { recursive: true, force: true });
    throw e;
  }
  launch(name);
  console.log(`[${name}] started in ${project}`);
}

function summary(s: State): string {
  if (s.status === "done") return `[${s.name}] done: ${s.prUrl}`;
  if (s.status === "stuck") return `[${s.name}] stuck: ${s.reason!.split("\n")[0]}`;
  if (s.status === "cancelled") return `[${s.name}] cancelled`;
  if (s.status === "waiting") return `[${s.name}] waiting for an answer: ${s.question!.replace(/\s+/g, " ")}`;
  if (s.status === "paused") return `[${s.name}] paused by you, at: ${step(s)}`;
  if (!alive(s)) return `[${s.name}] dead: the run stopped unexpectedly. Continue with: lazyass run ${s.name}`;
  if (s.limitUntil)
    return `[${s.name}] waiting for a usage limit, trying again ${new Date(s.limitUntil).toLocaleString()}: ${step(s)}`;
  if (existsSync(pauseFile(s.name))) return `[${s.name}] pausing after this task: ${step(s)}`;
  return `[${s.name}] running: ${step(s)}`;
}

const details = (s: State) =>
  [
    summary(s),
    s.status === "stuck" && s.reason,
    ...pending(s).map((id) => `Message not handled yet: ${messageText(s.name, id)}`),
    s.why && `Recipe: ${s.why}`,
    s.prUrl && `Pull request: ${s.prUrl}`,
    s.status === "done" &&
      s.mapDrift &&
      `Map: ${s.mapDrift} screen${s.mapDrift > 1 ? "s" : ""} changed since the map last described ${s.mapDrift > 1 ? "them" : "it"}. After merging, see which: lazyass map --project "${s.project}"`,
    `Project: ${s.project}`,
    `Branch: ${branchOf(s.name)}`,
    s.status !== "cancelled" && `Worktree: ${worktreeDir(s.name)}`,
    hasScreenshots(s.name) && `Screenshots: ${screenshotDir(s.name)}`,
    `Log: ${logPath(s.name)}`,
  ]
    .filter(Boolean)
    .join("\n");

async function status(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { wait: { type: "boolean" } } });
  const [name] = positionals;
  if (name) {
    let s = existing(name);
    while (values.wait && s.status === "running" && alive(s)) {
      await Bun.sleep(500);
      s = existing(name);
    }
    // The run may have finished between reading the state and probing the lock.
    return console.log(details(existing(name)));
  }
  if (values.wait) throw new Error("--wait needs a feature name.");
  const dir = join(home(), "features");
  const all = (existsSync(dir) ? readdirSync(dir).sort() : []).flatMap((n) => load(n) ?? []);
  console.log(all.map(summary).join("\n") || "No features yet.");
}

async function cancel(args: string[]) {
  const name = existing(args[0]).name;
  const held = await takeLock(name);
  try {
    const s = existing(name);
    if (s.status === "cancelled") return console.log(`[${name}] already cancelled.`);
    const wt = worktreeDir(name);
    if (existsSync(join(wt, ".git"))) {
      await clearIndexLock(wt);
      // If this throws, the worktree stays: nothing is lost.
      if (["setup", "check", "app", "verify"].includes(s.phase)) await discardNoise(s);
      else await commitAll(s, "Unfinished work, saved by cancel");
    }
    const kept = join(wt, ".lazyass");
    if (existsSync(kept)) cpSync(kept, join(featureDir(name), "feature-state"), { recursive: true });
    const notes: string[] = [];
    if (s.prUrl) {
      const gh = Bun.which("gh");
      const r = gh ? await exec([gh, "pr", "close", s.prUrl], { cwd: s.project, timeoutMs: 180_000 }) : undefined;
      notes.push(
        r?.code === 0 ? `Closed ${s.prUrl}.` : `Could not close ${s.prUrl}: ${r?.err.trim() ?? "gh is not on PATH"}`,
      );
    }
    // rmSync removes links without following them; git would delete what a junction points to.
    rmSync(wt, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
    await gitTry(s.project, ["worktree", "remove", "--force", wt]);
    Object.assign(s, { status: "cancelled", reason: undefined, limitUntil: undefined });
    rmSync(pauseFile(name), { force: true });
    save(s);
    console.log([`[${name}] cancelled. The work is kept on branch ${branchOf(name)}.`, ...notes].join("\n"));
  } finally {
    held.close();
  }
}

async function map(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { project: { type: "string" } } });
  const [sub, ...files] = positionals;
  if (sub !== undefined && sub !== "check") throw new Error(USAGE);
  const project = await projectRoot(values.project);
  await (sub ? mapCheck(project, files) : mapStatus(project));
}

function link(name: string) {
  const src = join(REPO, "skills", name);
  const dest = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "skills", name);
  const there = lstatSync(dest, { throwIfNoEntry: false });
  if (there) {
    if (!there.isSymbolicLink() || !existsSync(dest) || realpathSync(dest) !== realpathSync(src))
      throw new Error(
        `${dest} already exists and is not this install's link. Remove it yourself, then run install again.`,
      );
    console.log(`Already installed: ${dest}`);
  } else {
    mkdirSync(dirname(dest), { recursive: true });
    symlinkSync(src, dest, "junction"); // a plain symlink outside Windows
    console.log(`Linked ${dest} -> ${src}`);
  }
}

function install() {
  const refused: string[] = [];
  for (const skill of readdirSync(join(REPO, "skills"), { withFileTypes: true })) {
    if (!skill.isDirectory()) continue;
    try {
      link(skill.name);
    } catch (e: any) {
      refused.push(e.message);
    }
  }
  if (refused.length) throw new Error(refused.join("\n"));
  console.log(`To get \`lazyass\` on PATH, run \`bun link\` in ${ROOT}`);
}

const [command, ...args] = process.argv.slice(2);
const commands: Record<string, () => unknown> = {
  start: () => start(args),
  status: () => status(args),
  cancel: () => cancel(args),
  steer: () => steer(args, existing),
  pause: () => pause(args, existing),
  resume: () => resume(args, existing),
  run: async () => {
    await run(existing(args[0]).name);
    console.log(summary(existing(args[0])));
  },
  map: () => map(args),
  install,
};

try {
  if (!commands[command ?? ""]) throw new Error(USAGE);
  await commands[command!]!();
} catch (e: any) {
  console.error(e.message);
  process.exit(1);
}
