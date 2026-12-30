// The project: lazyass.toml, git, and the rules on what may reach GitHub.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";

import { messageOf } from "./errors.ts";
import { isTable } from "./guards.ts";
import { home, worktreeDir } from "./paths.ts";
import { exec } from "./process.ts";
import { type Config, isLevel, LEVELS, type State } from "./state.ts";

const EXAMPLE = `check = ["bun test"]
setup = ["bun install"]
copy = [".env"]
offLimits = ["backups/**"]`;

/** What agents may not read or change. */
export const offLimits = (s: Pick<State, "config">) => ["lazyass.toml", ...s.config.offLimits, ...s.config.copy];

export const branchOf = (name: string) => `lazyass/${name}`;

export function loadConfig(root: string): Config {
  const file = join(root, "lazyass.toml");
  if (!existsSync(file))
    throw new Error(
      `No lazyass.toml in ${root}. Ask Claude to "connect this project to lazyass", or write one. Only "check" is required:\n${EXAMPLE}`,
    );
  const bad = (why: string): never => {
    throw new Error(`lazyass.toml: ${why}. Example:\n${EXAMPLE}`);
  };
  const parse = (): unknown => {
    try {
      return Bun.TOML.parse(readFileSync(file, "utf8"));
    } catch (e) {
      return bad(`not valid TOML (${messageOf(e)})`);
    }
  };
  const isTexts = (v: unknown): v is string[] =>
    Array.isArray(v) && v.every((x) => typeof x === "string" && x.trim() !== "");
  const parsed = parse();
  const raw = isTable(parsed) ? parsed : {};
  const known = ["setup", "copy", "check", "quickCheck", "preview", "deploy", "offLimits", "level", "verify"];
  for (const key of Object.keys(raw)) if (!known.includes(key)) bad(`unknown key "${key}"`);
  const list = (key: string): string[] => {
    const v = raw[key] ?? [];
    return isTexts(v) ? v : bad(`"${key}" must be an array of non-empty strings`);
  };
  const text = (key: string): string | undefined => {
    const v = raw[key];
    return v === undefined || typeof v === "string" ? v : bad(`"${key}" must be a string`);
  };
  const quickCheck = (v: unknown): string | undefined => {
    if (v === undefined) return;
    return typeof v === "string" && v.trim() ? v.trim() : bad(`"quickCheck" must be a non-empty string`);
  };
  const level = (v: unknown): Config["level"] =>
    v === undefined || isLevel(v) ? v : bad(`"level" must be one of: ${LEVELS.join(", ")}`);
  const inside = (g: string, what: string) => {
    const p = g
      .replaceAll("\\", "/")
      .replace(/^(\.\/)+/, "")
      .replace(/\/+$/, "");
    if (
      /^(\/|~|[a-z]:)/i.test(p) ||
      p.split("/").some((part) => part === ".." || part.toLowerCase() === ".git") ||
      !p ||
      p === "."
    )
      bad(`${what} must be a path inside the project`);
    return p;
  };
  const globs = (key: string) =>
    list(key).map((g) => {
      const p = inside(g, `"${key}" entry "${g}"`);
      if (/^!|[{}]/.test(p)) bad(`"${key}" entry "${g}": "!" and "{}" are not supported`);
      return p;
    });
  const verify = (v: unknown): Config["verify"] => {
    if (v === undefined) return;
    if (!isTable(v)) return bad(`"verify" must be a table`);
    for (const key of Object.keys(v)) if (!["map", "start", "hosts"].includes(key)) bad(`unknown key "verify.${key}"`);
    const needed = (key: string): string => {
      const value = v[key];
      return typeof value === "string" && value.trim() ? value : bad(`"verify.${key}" must be a non-empty string`);
    };
    const [map, start, hosts] = [needed("map"), needed("start"), v.hosts ?? []];
    // They go into a browser flag. A dot and a letter at the end: no "localhost", no IP addresses.
    const label = "[a-z0-9]([a-z0-9-]*[a-z0-9])?";
    const host = new RegExp(`^(${label}\\.)+(?=[a-z0-9-]*[a-z])${label}$`, "i");
    if (!isTexts(hosts) || hosts.some((h) => !host.test(h)))
      return bad(`"verify.hosts" must be an array of host names such as "images.example.com"`);
    return { map: inside(map, `"verify.map"`), start, hosts };
  };
  const config = {
    setup: list("setup"),
    copy: globs("copy"),
    check: list("check"),
    quickCheck: quickCheck(raw.quickCheck),
    preview: text("preview"),
    deploy: text("deploy"),
    offLimits: globs("offLimits"),
    level: level(raw.level),
    verify: verify(raw.verify),
  };
  if (!config.check.length) bad(`"check" needs at least one command`);
  return config;
}

/** A pattern without "/" matches at any depth; a matched folder covers everything in it. */
export function matches(path: string, pattern: string): boolean {
  const glob = new Bun.Glob(pattern.toLowerCase());
  const parts = path.toLowerCase().split("/");
  return pattern.includes("/")
    ? parts.some((_, i) => glob.match(parts.slice(0, i + 1).join("/")))
    : parts.some((part) => glob.match(part));
}

/**
 * Whether a path a plan lists covers a file: one ending in "/" covers what is below it, one with "*" is a pattern,
 * and any other is that very file, unlike in `matches`, where "README.md" is one at any depth.
 */
export const covers = (entry: string, path: string) =>
  entry === path || (entry.endsWith("/") && path.startsWith(entry)) || (entry.includes("*") && matches(path, entry));

/** The same meaning as `matches`, written as permission rules for an agent. */
export const denyRules = (patterns: string[]) =>
  patterns
    .flatMap((p) => (p.includes("/") ? [p, `${p}/**`] : [p, `${p}/**`, `**/${p}`, `**/${p}/**`]))
    .flatMap((p) => [`Read(./${p})`, `Edit(./${p})`]);

export async function git(cwd: string, args: string[], input?: string): Promise<string> {
  const r = await gitTry(cwd, args, input);
  if (r.code !== 0)
    throw new Error(`git ${args.join(" ")} failed: ${r.err.trim() || r.out.trim() || `exit code ${r.code}`}`);
  return r.out;
}

export const gitTry = (cwd: string, args: string[], input?: string) =>
  exec(["git", "-c", "core.quotePath=false", ...args], {
    cwd,
    input,
    timeoutMs: 180_000,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      // In a worktree that lost its .git, git must not go on to a repository around it, such as dotfiles in the home folder.
      GIT_CEILING_DIRECTORIES: [process.env.GIT_CEILING_DIRECTORIES, join(home(), "worktrees")]
        .filter(Boolean)
        .join(delimiter),
    },
  });

export const zlist = (out: string) => out.split("\0").filter(Boolean);
export const untracked = async (wt: string) => zlist(await git(wt, ["ls-files", "-z", "-o", "--exclude-standard"]));

/** The freshly fetched default branch of origin. */
export async function baseOf(root: string): Promise<{ base: string; baseSha: string }> {
  const sha = async (ref: string) =>
    (await gitTry(root, ["rev-parse", "--verify", "-q", `${ref}^{commit}`])).out.trim();
  await git(root, ["fetch", "--quiet", "origin"]);
  const head = /^ref: refs\/heads\/(\S+)\s+HEAD/m.exec(
    await git(root, ["ls-remote", "--symref", "origin", "HEAD"]),
  )?.[1];
  for (const base of [head, "main", "master"]) {
    const baseSha = base && (await sha(`refs/remotes/origin/${base}`));
    if (base && baseSha) return { base, baseSha };
  }
  throw new Error("Can't find the default branch of origin.");
}

async function ignored(cwd: string, paths: string[]): Promise<string[]> {
  if (!paths.length) return [];
  const r = await gitTry(cwd, ["check-ignore", "--no-index", "-z", "--stdin"], paths.join("\0") + "\0");
  if (r.code > 1) throw new Error(`git check-ignore failed: ${r.err}`);
  return zlist(r.out);
}

/** Whether `commit` has all of `ancestor`. */
export async function isAncestor(cwd: string, ancestor: string, commit: string): Promise<boolean> {
  const r = await gitTry(cwd, ["merge-base", "--is-ancestor", ancestor, commit]);
  if (r.code > 1) throw new Error(`git merge-base failed: ${r.err}`);
  return r.code === 0;
}

/**
 * The tree that merging two commits gives, without touching a worktree or an index, so no merge is ever
 * left in progress. Conflicted files hold markers labelled with the two arguments. Needs git 2.38.
 */
export async function mergeTree(cwd: string, ours: string, theirs: string) {
  const run = async (args: string[]) => {
    const merge = ["-c", "merge.directoryRenames=false", "merge-tree", "--write-tree", "--name-only", ...args];
    const r = await gitTry(cwd, [...merge, ours, theirs]);
    if (r.code > 1) throw new Error(`git merge-tree failed (git 2.38 or later is needed): ${r.err.trim()}`);
    return r;
  };
  const r = await run(["-z", "--no-messages"]);
  const [tree = "", ...conflicted] = zlist(r.out).map((p) => p.trim());
  // After the tree and the files comes an empty line, then what git says.
  const messages = r.code === 1 ? (await run([])).out.replace(/\r\n/g, "\n").split("\n\n").slice(1).join("\n\n") : "";
  return { tree, conflicted, messages: messages.trim() };
}

/**
 * What the commits on the branch touched. A merge that brought in the base (a parent the base already has)
 * counts only for how it differs from that parent: what the base itself did is not the branch's work, but
 * what the merge changed, or set back to an older version, is. Any other merge counts against every parent.
 */
async function touched(s: State, wt: string, unpushed: boolean): Promise<string[]> {
  const branch = `refs/heads/${branchOf(s.name)}`;
  // Without a "--" after them, git looks for files with these names, and fails if there is one or the path is too long.
  const range = [...(unpushed ? [branch, "--not", "--remotes=origin"] : [`${s.baseSha}..${branch}`]), "--"];
  const names = ["-z", "--name-only", "--no-renames"];
  const paths = zlist(await git(wt, ["log", "--format=", ...names, "--no-merges", ...range]));
  const merges = (await git(wt, ["rev-list", "--merges", "--parents", ...range])).split("\n").filter(Boolean);
  const onGitHub = async (commit: string) =>
    !(await git(wt, ["rev-list", "-1", commit, "--not", "--remotes=origin", "--"])).trim();
  for (const line of merges) {
    const [merge = "", ...parents] = line.trim().split(" ");
    let main: string | undefined;
    for (const parent of parents)
      if ((await isAncestor(wt, parent, s.baseSha)) || (unpushed && (await onGitHub(parent)))) main = parent;
    for (const parent of main ? [main] : parents)
      paths.push(...zlist(await git(wt, ["diff-tree", "-r", ...names, parent, merge, "--"])));
  }
  return paths;
}

/**
 * Paths that must never reach GitHub: anything a commit on the branch touched (not just the final diff),
 * plus uncommitted work. Returns them with the reason.
 * `unpushedTo`: look at every commit that is not on GitHub instead, for a push to this base there.
 */
export async function forbidden(s: State, unpushedTo?: string): Promise<Map<string, string>> {
  const wt = worktreeDir(s.name);
  const committed = await touched(s, wt, unpushedTo !== undefined);
  const own = new Set([...s.copied, ...s.setupFiles]);
  const pending = [
    ...zlist(await git(wt, ["diff", "-z", "--name-only", "--no-renames", "HEAD", "--"])),
    ...(await untracked(wt)).filter((p) => !own.has(p)),
  ];
  const paths = [...new Set([...committed, ...pending].map((p) => p.replace(/^\n/, "")))].filter(Boolean);
  // Ignore rules of the main checkout too: an agent can edit the worktree's .gitignore.
  const ignoredSet = new Set([...(await ignored(s.project, paths)), ...(await ignored(wt, paths))]);
  // What is not on GitHub yet may itself hold the bad file.
  const tree = unpushedTo === undefined ? s.baseSha : `refs/remotes/origin/${unpushedTo}`;
  const inBase = new Set(zlist(await git(wt, ["ls-tree", "-r", "-z", "--name-only", tree])));
  const copied = new Set(s.copied.map((p) => p.toLowerCase()));
  const found = new Map<string, string>();
  for (const p of paths) {
    if (p.toLowerCase().startsWith(".lazyass/")) found.set(p, "feature state");
    else if (p.toLowerCase() === "lazyass.toml" || s.config.offLimits.some((g) => matches(p, g)))
      found.set(p, "off limits");
    else if (copied.has(p.toLowerCase())) found.set(p, "brought in by copy");
    else if (ignoredSet.has(p) && !inBase.has(p)) found.set(p, "git-ignored");
  }
  return found;
}

const commitStaged = async (wt: string, message: string) => {
  if ((await gitTry(wt, ["diff", "--cached", "--quiet"])).code !== 0)
    await git(wt, ["commit", "--quiet", "--no-verify", "-m", message]);
};

/** Commits leftover work, leaving out copied, setup and forbidden files. */
export async function commitAll(s: State, message: string) {
  const wt = worktreeDir(s.name);
  const skip = [...s.copied, ...s.setupFiles, ...(await forbidden(s)).keys()];
  await git(wt, ["add", "-A"]);
  if (skip.length)
    await git(
      wt,
      ["--literal-pathspecs", "reset", "-q", "--pathspec-from-file=-", "--pathspec-file-nul"],
      skip.join("\0"),
    );
  await commitStaged(wt, message);
}

/** Throws away what `setup` or `check` left behind. Only safe after commitAll. */
export async function discardNoise(s: State) {
  const wt = worktreeDir(s.name);
  await git(wt, ["reset", "--quiet", "--hard", "HEAD", "--"]);
  const own = new Set([...s.copied, ...s.setupFiles]);
  // A process just killed may hold a file for a moment on Windows.
  for (const p of await untracked(wt))
    if (!own.has(p)) rmSync(join(wt, p), { force: true, recursive: true, maxRetries: 10, retryDelay: 100 });
}

/** Files in the worktree that no commit has: changed, or new and neither copied, made by setup nor feature state. */
export async function uncommitted(s: State): Promise<string[]> {
  const wt = worktreeDir(s.name);
  const own = new Set([...s.copied, ...s.setupFiles]);
  return [
    ...zlist(await git(wt, ["diff", "-z", "--name-only", "--no-renames", "HEAD", "--"])),
    ...(await untracked(wt)).filter((p) => !own.has(p) && !p.startsWith(".lazyass/")),
  ];
}

/** A killed git process leaves this behind. Only call while holding the feature lock. */
export async function clearIndexLock(wt: string) {
  rmSync(resolve(wt, (await git(wt, ["rev-parse", "--git-path", "index.lock"])).trim()), { force: true });
}

/** The last commit of the feature's branch. */
export const headOf = async (s: State) =>
  (await git(worktreeDir(s.name), ["rev-parse", `refs/heads/${branchOf(s.name)}`])).trim();

/** Whether the branch differs from a commit, by default the one it started from. */
export const hasChanges = async (s: State, since = s.baseSha) =>
  (await gitTry(worktreeDir(s.name), ["diff", "--quiet", since, `refs/heads/${branchOf(s.name)}`, "--"])).code !== 0;

export const filesBetween = async (s: State, from: string, to: string) =>
  zlist(await git(worktreeDir(s.name), ["diff", "-z", "--name-only", "--no-renames", from, to, "--"]));

/** Every file the branch changed since it started, as `git diff --name-status` has it. */
export const changedFiles = async (s: State) =>
  (
    await git(worktreeDir(s.name), [
      "diff",
      "--name-status",
      "--no-renames",
      s.baseSha,
      `refs/heads/${branchOf(s.name)}`,
      "--",
    ])
  ).trim();

/** Which of these files were changed or deleted on the branch after a commit, as `git diff --name-status` has it. */
export async function changesSince(s: State, sha: string, files: string[]): Promise<string> {
  if (!files.length) return ""; // without paths, git would list every file
  const args = [
    "--literal-pathspecs",
    "diff",
    "--name-status",
    "--no-renames",
    sha,
    `refs/heads/${branchOf(s.name)}`,
    "--",
    ...files,
  ];
  return (await git(worktreeDir(s.name), args)).trim();
}
