// The feature map of a project: what it covers, and how far it is behind the code.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { type Config, configFile, loadConfig, MAP, type VerifyConfig } from "../config.ts";
import { git, gitTry, zlist } from "../git.ts";
import { worktreeDir } from "../paths.ts";
import type { State } from "../state.ts";

export const hasMap = (dir: string, map: string) => existsSync(join(dir, map, "README.md"));

/** Where the map is in a feature's worktree: the project may have moved it since the start. */
export function mapIn(s: State): string | undefined {
  const map = s.config.verify?.map;
  const wt = worktreeDir(s.name);
  return map && !hasMap(wt, map) && hasMap(wt, MAP) ? MAP : map;
}

/**
 * The rule in this worktree by which git would leave a new file of the map in `.lazyass/` out, if there is one.
 * `--no-index`: for a file that is in git already, git would say that no rule counts.
 */
export async function ruleAgainstMap(wt: string): Promise<{ file: string; rule: string } | undefined> {
  const asked = ["check-ignore", "--no-index"];
  const path = `${MAP}/new.md`;
  if ((await gitTry(wt, [...asked, "-q", path])).code !== 0) return;
  // "<file>:<line>:<rule>", a tab, and the path.
  const [, file = "", rule = ""] = /^(.+?):\d+:(.*)\t/.exec((await gitTry(wt, [...asked, "-v", path])).out) ?? [];
  return { file, rule };
}

/** The feature files: every Markdown file of the map but its index. */
export const featureFiles = (dir: string) =>
  readdirSync(dir, { withFileTypes: true })
    .filter((f) => f.isFile() && /\.md$/i.test(f.name) && f.name.toLowerCase() !== "readme.md")
    .map((f) => f.name)
    .sort();

function coveredPaths(text: string): string[] {
  const head = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
  const line = /^covers:(.*)$/m.exec(head)?.[1] ?? "";
  return line
    .split(",")
    .map((p) => p.trim().replaceAll("\\", "/"))
    .filter(Boolean);
}

/** For each map file: what it covers that changed since the commit that last touched it. */
export async function drift(root: string, map: string) {
  const files = featureFiles(join(root, map));
  const behind: { file: string; changed: string[] }[] = [];
  const uncovered: string[] = [];
  const unmatched: { file: string; pattern: string }[] = [];
  for (const file of files) {
    const specs: string[] = [];
    const patterns = coveredPaths(readFileSync(join(root, map, file), "utf8"));
    if (!patterns.length) uncovered.push(file);
    for (const pattern of patterns) {
      // `:(glob)` in front makes any magic of the pattern plain text. git fails on a path outside the repository.
      const inside = !/^(\/|[a-z]:)/i.test(pattern) && !pattern.split("/").includes("..");
      if (inside) specs.push(`:(glob)${pattern}`);
      if (!inside || !(await git(root, ["ls-files", "-z", "--", `:(glob)${pattern}`])))
        unmatched.push({ file, pattern });
    }
    if (!specs.length) continue;
    const path = `:(literal)${map}/${file}`;
    const since = (await git(root, ["log", "-1", "--format=%H", "HEAD", "--", path])).trim();
    // Not committed yet: it is being brought up to date.
    if (!since || (await git(root, ["--no-optional-locks", "status", "--porcelain", "--", path]))) continue;
    const changed = zlist(
      await git(root, ["diff", "-z", "--name-only", "--no-renames", since, "HEAD", "--", ...specs]),
    );
    if (changed.length) behind.push({ file, changed });
  }
  return { files, behind, uncovered, unmatched };
}

/** For `status`, counted once at handover. Never in the way: any trouble means no line. */
export async function screensBehind(s: State): Promise<number | undefined> {
  try {
    const map = mapIn(s);
    const wt = worktreeDir(s.name);
    if (!map || !hasMap(wt, map)) return;
    return new Set((await drift(wt, map)).behind.flatMap((f) => f.changed)).size;
  } catch {
    // no line
  }
}

type Size = { files: number; behind: number };
/** The last count of each project, and what it was made from: counting starts several git commands for each file. */
const sizes = new Map<string, { of: string; size: Promise<Size> }>();

/** How many files the map has, and how many of them are behind the code. Nothing without a map. */
export async function mapSize(project: string, { verify }: Config): Promise<Size | undefined> {
  if (!verify || !hasMap(project, verify.map)) return;
  const { map } = verify;
  const times = featureFiles(join(project, map)).map((f) => [f, statSync(join(project, map, f)).mtimeMs]);
  const of = JSON.stringify([map, await git(project, ["rev-parse", "HEAD"]), times]);
  const known = sizes.get(project);
  if (known?.of === of) return known.size;
  const size = drift(project, map).then(({ files, behind }) => ({ files: files.length, behind: behind.length }));
  sizes.set(project, { of, size });
  // A failure is not kept.
  size.catch(() => (sizes.get(project)?.size === size ? sizes.delete(project) : undefined));
  return size;
}

export function mapOf(project: string): VerifyConfig & { config: Config } {
  const config = loadConfig(project);
  const { verify } = config;
  const why = !verify
    ? `${configFile(project)} has no "verify"`
    : !hasMap(project, verify.map) && `There is no ${verify.map}/README.md`;
  if (!verify || why) throw new Error(`${why}, so ${project} has no feature map. Make one with the factory-map skill.`);
  return { ...verify, config };
}
