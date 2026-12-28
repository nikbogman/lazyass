// `lazyass start`.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";

import { baseOf, branchOf, git, gitTry, loadConfig } from "../git.ts";
import { exec } from "../process.ts";
import { featureDir, lock, RECIPES, save, worktreeDir } from "../state.ts";
import { checkName, launch, projectRoot, USAGE, userWords } from "./shared.ts";

/** Why the finished work could not become a pull request. */
async function cannotPublish(project: string): Promise<string | undefined> {
  const origin = await gitTry(project, ["remote", "get-url", "origin"]);
  if (origin.code !== 0)
    return `the project has no "origin" remote to open a pull request on. Add it with: git remote add origin <url>`;
  const gh = Bun.which("gh");
  if (!gh) return "gh is not on PATH. Install it from https://cli.github.com, then: gh auth login";
  // An ssh address may name an alias from the user's ssh config, which gh doesn't know: then gh checks all its hosts.
  const host = /^https:/.test(origin.out) ? ["--hostname", new URL(origin.out.trim()).hostname] : [];
  const status = (more: string[]) =>
    exec([gh, "auth", "status", ...host, ...more], { cwd: project, timeoutMs: 60_000 });
  const auth = await status([]);
  if (auth.code === 0) return;
  // Without a connection the text says "The token is invalid". Only the JSON, which older versions don't have, says why.
  const why = await status(["--json", "hosts", "--jq", ".hosts[][].error // empty"]);
  const reason = why.code === 0 && !why.out.includes("401 Unauthorized") && why.out.trim(); // for 401 the text is right
  const said = reason || auth.err.trim() || auth.out.trim() || `exit code ${auth.code}`;
  return `gh can't use GitHub: ${said.replace(/\s+/g, " ").replace(/\.$/, "")}. Check your connection, or log in with: gh auth login`;
}

/** Holds the project's path from just before the worktree and branch are made until the state is saved. */
const unfinished = (name: string) => join(featureDir(name), "starting");

const isSaved = (name: string) => existsSync(join(featureDir(name), "state.json"));

/** Removes the worktree and branch of a start that failed or was killed. Call with the feature's lock. */
async function undo(name: string) {
  if (isSaved(name) || !existsSync(unfinished(name))) return;
  const project = readFileSync(unfinished(name), "utf8");
  rmSync(worktreeDir(name), { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  if (existsSync(project)) {
    // Twice --force: git locks a worktree while it makes it.
    await gitTry(project, ["worktree", "remove", "--force", "--force", worktreeDir(name)]);
    await gitTry(project, ["branch", "-D", branchOf(name)]);
  }
  rmSync(unfinished(name));
}

export async function start(args: string[]) {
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
  const forced = RECIPES.find((r) => r === values.recipe);
  if (values.recipe !== undefined && !forced) throw new Error(`No recipe "${values.recipe}": ${RECIPES.join(", ")}.`);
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

  const problem = await cannotPublish(project);
  if (problem) throw new Error(`[${name}] not started: ${problem}`);

  const duplicate = () => new Error(`[${name}] already exists. Pick another --name.`);
  mkdirSync(featureDir(name), { recursive: true });
  // The lock and then the saved state claim the name. The folder alone doesn't: a start that failed leaves it.
  const held = lock(name, 1000);
  if (!held) throw duplicate();
  const wt = worktreeDir(name);
  try {
    if (isSaved(name)) throw duplicate();
    await undo(name);
    const { base, baseSha } = await baseOf(project);
    for (const ref of [`refs/heads/${branchOf(name)}`, `refs/remotes/origin/${branchOf(name)}`])
      if ((await gitTry(project, ["rev-parse", "--verify", "-q", ref])).code === 0) throw duplicate();
    mkdirSync(dirname(wt), { recursive: true });
    writeFileSync(unfinished(name), project);
    await git(project, ["worktree", "add", "--quiet", "-b", branchOf(name), wt, baseSha]);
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
    rmSync(unfinished(name));
  } catch (e) {
    await undo(name);
    throw e;
  } finally {
    held.close();
  }
  launch(name);
  console.log(`[${name}] started in ${project}`);
}
