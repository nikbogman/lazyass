// Starting a feature.
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

import { ignoreState } from "../agents/files.ts";
import { losesMap } from "../app-checks/map.ts";
import { branchOf } from "../branch.ts";
import { type Config, type Level, MAP } from "../config.ts";
import { baseOf, git, gitTry } from "../git.ts";
import { lock, lockFile } from "../lock.ts";
import { featureDir, home, worktreeDir } from "../paths.ts";
import { startingPoint } from "../run/base.ts";
import { places, takePlace } from "../run/queue.ts";
import type { Recipe, State } from "../state.ts";
import { configOf } from "./config.ts";
import { githubLogin } from "./connections.ts";
import { ActionError, checkName, isName, launch, refuse, relaunch, revive, SENT_OTHER, startedWith } from "./shared.ts";
import { removeWorktree } from "./worktree.ts";

/** The project a folder belongs to. */
export async function projectOf(folder: string): Promise<string> {
  if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory())
    throw new ActionError("project_problem", "The folder of the project is gone.", {
      full: `There is no folder ${folder}.`,
    });
  const r = await gitTry(folder, ["rev-parse", "--show-toplevel"]);
  if (r.code !== 0)
    throw new ActionError("project_problem", "The folder of the project is not in a git repository.", {
      full: `${folder} is not in a git repository. Name the project with --project.`,
    });
  return resolve(r.out.trim());
}

/** A name for a request that comes without one. */
function nameFor(request: string): string {
  const words = request
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 40)
    .replace(/^-+|-+$/g, "");
  if (/[a-z]/.test(words) && isName(words)) return words;
  // Without Latin letters, or a name that Windows keeps for itself: the local date and time, which Swedish writes as
  // 2026-01-31 15:42:10.
  return `request-${new Date().toLocaleString("sv").replace(/[-:]/g, "").replace(" ", "-")}`;
}

type GithubLogin = Awaited<ReturnType<typeof githubLogin>>;
const goodLogins = new Map<string, { login: Promise<GithubLogin>; at: number }>();
/**
 * Asks once a minute for all projects of a host: `gh` asks GitHub itself, which counts against the user's limit. A login
 * that doesn't work is asked again each time, so that the user sees at once that it is repaired.
 */
function recentLogin(...[gh, o]: Parameters<typeof githubLogin>): Promise<GithubLogin> {
  const which = JSON.stringify([gh, o.host]);
  const known = goodLogins.get(which);
  if (known && performance.now() - known.at < 60_000) return known.login;
  const asked = { login: githubLogin(gh, o), at: performance.now() };
  goodLogins.set(which, asked);
  const forget = () => void (goodLogins.get(which) === asked && goodLogins.delete(which));
  asked.login.then((login) => (login.isIn ? undefined : forget()), forget);
  return asked.login;
}

/**
 * Makes the folder of the feature state in a new worktree. Refuses if the project's own ignore rules would let that be
 * pushed, or would leave a new file of the map behind without a word. Those of the commit it starts from count.
 */
async function makeStateFolder(name: string, { verify }: Config) {
  const wt = worktreeDir(name);
  const problem = (text: string, full = text) => {
    const not = `[${name}] not started: `;
    return new ActionError("project_problem", not + text, { full: not + full });
  };
  if (await git(wt, ["ls-files", "--", ".lazyass/.gitignore"]))
    throw problem("lazyass needs .lazyass/.gitignore for itself. Remove it from the project.");
  ignoreState(name);
  if (verify?.map !== MAP || !(await losesMap(wt))) return;
  // "<file>:<line>:<rule>", a tab, and the path.
  const found = (await gitTry(wt, ["check-ignore", "-v", `${MAP}/new.md`])).out;
  const [, file = "", rule = ""] = /^(.+?):\d+:(.*)\t/.exec(found) ?? [];
  const why = (what: string, where: string) =>
    `git ignores ${MAP}, so new files of the feature map would get lost. Take the rule ${what} out of ${where}.`;
  const isOwn = /[\\/]info[\\/]exclude$/.test(file);
  const where = isOwn ? ".git/info/exclude" : isAbsolute(file) ? "your own git ignore file" : file;
  throw problem(why("for it", where), why(`"${rule}"`, file));
}

/** Why the finished work could not become a pull request. `isLook`: only to show it, so a recent login counts too. */
export async function cannotPublish(project: string, isLook = false): Promise<ActionError | undefined> {
  const problem = (text: string, full?: string) => new ActionError("project_problem", text, { full });
  const origin = await gitTry(project, ["remote", "get-url", "origin"]);
  if (origin.code !== 0)
    return problem(
      `the project has no "origin" remote to open a pull request on. Add it with: git remote add origin <url>`,
    );
  const gh = Bun.which("gh");
  if (!gh) return problem("gh is not on PATH. Install it from https://cli.github.com, then: gh auth login");
  // An ssh address may name an alias from the user's ssh config, which gh doesn't know: then gh checks all its hosts.
  const url = origin.out.trim();
  if (url.startsWith("https:") && !URL.canParse(url))
    return problem(`the address of "origin" is not a valid one. Correct it with: git remote set-url origin <url>`);
  const known = url.startsWith("https:") ? new URL(url).hostname : /[@/]github\.com[:/]/.test(url) && "github.com";
  const login = await (isLook ? recentLogin : githubLogin)(gh, {
    cwd: project,
    host: known || undefined,
    timeoutMs: 60_000,
  });
  if (login.isIn) return;
  const said = login.reason ?? login.said;
  const todo = "Check your connection, or log in with: gh auth login";
  return problem(
    `gh can't use GitHub. ${todo}`,
    `gh can't use GitHub: ${said.replace(/\s+/g, " ").replace(/\.$/, "")}. ${todo}`,
  );
}

/** Holds the commit the branch starts at and the project's path, from just before the worktree and branch are made until the state is saved. */
const unfinished = (name: string) => join(featureDir(name), "starting");

const isSaved = (name: string) => existsSync(join(featureDir(name), "state.json"));

/** Removes the worktree and branch of a start that failed or was killed. Call with the feature's lock. */
async function undo(name: string) {
  if (isSaved(name) || !existsSync(unfinished(name))) return;
  const [baseSha = "", project = ""] = readFileSync(unfinished(name), "utf8").split("\n");
  const there = existsSync(project); // else only the folder is left to remove
  await removeWorktree({ name, project: there ? project : featureDir(name) });
  rmSync(join(featureDir(name), "feature-state"), { recursive: true, force: true });
  // Only while it has no commits: then nobody has used it.
  if (there) await gitTry(project, ["update-ref", "-d", `refs/heads/${branchOf(name)}`, baseSha]);
  rmSync(unfinished(name));
}

export type Start = {
  /** A UUID from the sender: starting with it again gives the feature it started before. */
  id?: string;
  /** A folder in the project. */
  project: string;
  /** The user's exact words. */
  request: string;
  /** Without one it is made from the request, with a number behind it if it is taken. */
  name?: string;
  context?: string;
  recipe?: Recipe;
  level?: Level;
  /** The name of the feature this one builds on. */
  from?: string;
};

export type Started = { kind: "started" | "queued"; name: string; project: string };

export async function start(o: Start): Promise<Started> {
  if (o.id === undefined) return startNew(o);
  // Without the folder: another copy of the project may be the chosen one by now.
  const asked = JSON.stringify([o.request, o.name, o.context, o.recipe, o.level, o.from]);
  const hash = new Bun.CryptoHasher("sha256").update(asked).digest("hex");
  const dir = join(home(), "starts");
  mkdirSync(dir, { recursive: true });
  const held = lockFile(join(dir, `${o.id}.db`), 60_000);
  if (!held) throw new ActionError("failed", "This request is still being started. Try again in a moment.");
  try {
    const before = startedWith(o.id);
    if (!before) return await startNew(o, { id: o.id, hash });
    if (before.sent?.hash !== hash) throw SENT_OTHER();
    relaunch(before.name);
    return { kind: before.status === "queued" ? "queued" : "started", name: before.name, project: before.project };
  } finally {
    held.close();
  }
}

async function startNew(o: Start, sent?: State["sent"]): Promise<Started> {
  const { request } = o;
  if (!request.trim()) throw new ActionError("invalid", "What should be done?");
  const project = await projectOf(o.project);
  const config = configOf(project);
  places(); // a wrong config.toml is refused before anything is made
  const name = checkName(o.name ?? nameFor(request));

  const problem = await cannotPublish(project);
  const notStarted = `[${name}] not started: `;
  if (problem) return refuse("project_problem", "", notStarted)(problem);
  revive();
  // Before anything is made, so that a refusal leaves nothing behind.
  const from = o.from === undefined ? undefined : checkName(o.from);
  const unusable = refuse("not_allowed", "the thread to build on can't be used.", notStarted);
  const fromSha = from && (await startingPoint(from, project).catch(unusable));

  for (let n = 1; ; n++) {
    const free = n === 1 ? name : `${name}-${n}`;
    try {
      return await startAs(free, { ...o, project, config, from, fromSha, sent });
    } catch (e) {
      if (o.name !== undefined || !(e instanceof ActionError) || e.code !== "name_taken") throw e;
    }
  }
}

type Checked = Start & { config: Config; fromSha?: string; sent?: State["sent"] };

async function startAs(name: string, o: Checked): Promise<Started> {
  const { request, project, config, from, fromSha, sent } = o;
  const duplicate = () => new ActionError("name_taken", `[${name}] already exists. Pick another --name.`);
  if (isSaved(name)) throw duplicate(); // before the wait for the lock, which its run holds
  mkdirSync(featureDir(name), { recursive: true });
  // The lock and then the saved state claim the name. The folder alone doesn't: a start that failed leaves it.
  // Windows may free the lock of a killed start only later, when it is busy.
  const held = lock(name, 5000);
  if (!held) throw duplicate();
  const wt = worktreeDir(name);
  let got: "running" | "queued";
  try {
    if (isSaved(name)) throw duplicate();
    await undo(name);
    const main = await baseOf(project).catch(
      refuse(
        "project_problem",
        `[${name}] not started: origin could not be fetched. Check your connection and the address of origin.`,
      ),
    ); // fetches, with `from` too
    const base = from ? branchOf(from) : main.base;
    const baseSha = fromSha || main.baseSha;
    for (const ref of [`refs/heads/${branchOf(name)}`, `refs/remotes/origin/${branchOf(name)}`])
      if ((await gitTry(project, ["rev-parse", "--verify", "-q", ref])).code === 0) throw duplicate();
    if (existsSync(wt))
      throw new ActionError(
        "name_taken",
        `[${name}] not started: the folder of its worktree already exists. Remove it, or pick another --name.`,
        { full: `[${name}] not started: ${wt} already exists. Remove it, or pick another --name.` },
      );
    mkdirSync(dirname(wt), { recursive: true });
    writeFileSync(unfinished(name), `${baseSha}\n${project}`);
    await git(project, ["worktree", "add", "--quiet", "-b", branchOf(name), wt, baseSha]).catch(
      refuse("failed", `[${name}] not started: git could not make its worktree. A git hook or a full disk can be why.`),
    );
    const context = o.context?.trim() ?? "";
    await makeStateFolder(name, config);
    writeFileSync(
      join(wt, ".lazyass", "request.md"),
      `# Request\n\n${request}\n` + (context ? `\n# Context from the chat (not the user's words)\n\n${context}\n` : ""),
    );
    got = takePlace({
      name,
      sent,
      project,
      config: { ...config, level: o.level ?? config.level },
      request,
      context,
      base,
      baseSha,
      from,
      status: "running",
      phase: "dispatch",
      forced: o.recipe,
      reviews: [],
      task: 0,
      fixed: 0,
      attempts: 0,
      copied: [],
      setupFiles: [],
      spawnedAt: Date.now(),
    });
    rmSync(unfinished(name));
  } catch (e) {
    await undo(name);
    throw e;
  } finally {
    held.close();
  }
  launch(name);
  return { kind: got === "running" ? "started" : "queued", name, project };
}
