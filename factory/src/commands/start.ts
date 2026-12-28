// `lazyass start`.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";

import { baseOf, branchOf, git, gitTry, loadConfig } from "../git.ts";
import { featureDir, hasCode, home, RECIPES, save, worktreeDir } from "../state.ts";
import { checkName, launch, projectRoot, USAGE, userWords } from "./shared.ts";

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

  const duplicate = () => new Error(`[${name}] already exists. Pick another --name.`);
  mkdirSync(join(home(), "features"), { recursive: true });
  try {
    mkdirSync(featureDir(name)); // claims the name
  } catch (e) {
    throw hasCode(e, "EEXIST") ? duplicate() : e;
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
