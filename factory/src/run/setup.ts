// Brings a worktree up: copied files and `setup`.
import { cpSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

import { discardNoise } from "../branch.ts";
import { git, tracked, untracked } from "../git.ts";
import { worktreeDir } from "../paths.ts";
import { commands } from "../recipes/build.ts";
import { save, type State, update } from "../state.ts";
import { stuck } from "./end.ts";

async function copyFiles(s: State) {
  const wt = worktreeDir(s.name);
  const committed = await tracked(wt);
  const root = realpathSync(s.project);
  const copied = new Set(s.copied);
  for (const pattern of s.config.copy) {
    const found = [...new Bun.Glob(pattern).scanSync({ cwd: s.project, dot: true, onlyFiles: false })];
    for (const match of found) {
      const isDir = lstatSync(join(s.project, match)).isDirectory();
      const files = isDir
        ? [...new Bun.Glob("**").scanSync({ cwd: join(s.project, match), dot: true })].map((f) => join(match, f))
        : [match];
      for (const file of files) {
        const path = file.split(sep).join("/");
        if (committed.has(path)) continue; // the worktree has the committed version already
        const real = realpathSync(join(s.project, file));
        if (relative(root, real).startsWith("..")) throw new Error(`copy: ${path} points outside the project.`);
        mkdirSync(dirname(join(wt, file)), { recursive: true });
        cpSync(real, join(wt, file));
        copied.add(path);
      }
    }
  }
  s.copied = [...copied];
}

/** Copied files and `setup`. Returns what failed, or nothing; a failure leaves what `setup` did behind. */
export async function prepare(s: State): Promise<string | undefined> {
  const wt = worktreeDir(s.name);
  await copyFiles(s);
  save(s);
  const broken = await commands(s, s.config.setup);
  if (broken) return broken;
  await git(wt, ["reset", "--quiet", "--hard", "HEAD"]); // e.g. a lockfile rewritten by the install
  const copied = new Set(s.copied);
  s.setupFiles = [...new Set([...s.setupFiles, ...(await untracked(wt)).filter((p) => !copied.has(p))])];
}

/** The setup of a run: without it the feature is stuck. */
export async function setUp(s: State) {
  update(s, { phase: "setup" });
  const broken = await prepare(s);
  if (broken) {
    await discardNoise(s); // it is no work, and would keep a later message from being taken
    s.green = false;
    await stuck(s, `Setup failed. ${broken}`);
  }
}
