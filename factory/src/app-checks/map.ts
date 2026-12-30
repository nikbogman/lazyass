// The feature map of a project: what it covers, and how far it is behind the code.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { type Config, loadConfig } from "../config.ts";
import { git, zlist } from "../git.ts";
import { worktreeDir } from "../paths.ts";
import type { State } from "../state.ts";

/** The feature files: every Markdown file of the map but its index. */
export const featureFiles = (dir: string) =>
  readdirSync(dir, { withFileTypes: true })
    .filter((f) => f.isFile() && /\.md$/i.test(f.name) && f.name.toLowerCase() !== "readme.md")
    .map((f) => f.name)
    .sort();

function covers(text: string): string[] {
  const head = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
  const line = /^covers:(.*)$/m.exec(head)?.[1] ?? "";
  return line
    .split(",")
    .map((p) => p.trim().replaceAll("\\", "/"))
    .filter(Boolean);
}

/** For each map file: what it covers that changed since the commit that last touched it. */
async function drift(root: string, map: string) {
  const files = featureFiles(join(root, map));
  const behind: { file: string; changed: string[] }[] = [];
  const uncovered: string[] = [];
  const unmatched: { file: string; pattern: string }[] = [];
  for (const file of files) {
    const specs: string[] = [];
    const patterns = covers(readFileSync(join(root, map, file), "utf8"));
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
  const map = s.config.verify?.map;
  try {
    const wt = worktreeDir(s.name);
    if (!map || !existsSync(join(wt, map, "README.md"))) return;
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
  if (!verify || !existsSync(join(project, verify.map, "README.md"))) return;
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

export function mapOf(project: string): NonNullable<Config["verify"]> & { config: Config } {
  const config = loadConfig(project);
  const { verify } = config;
  const why = !verify
    ? `lazyass.toml has no "verify"`
    : !existsSync(join(project, verify.map, "README.md")) && `There is no ${verify.map}/README.md`;
  if (!verify || why) throw new Error(`${why}, so ${project} has no feature map. Make one with the factory-map skill.`);
  return { ...verify, config };
}

export async function mapStatus(project: string) {
  const { files, behind, uncovered, unmatched } = await drift(project, mapOf(project).map);
  const count = `${files.length} ${files.length === 1 ? "file" : "files"}`;
  const lines = behind.length
    ? [`${behind.length} of ${files.length} map ${files.length === 1 ? "file is" : "files are"} behind the code:`]
    : [`The map is up to date (${count}).`];
  for (const { file, changed } of behind)
    lines.push(
      `- ${file}: ${changed.slice(0, 2).join(", ")}${changed.length > 2 ? ` (+${changed.length - 2} more)` : ""}`,
    );
  if (uncovered.length) lines.push(`No "covers", so not compared: ${uncovered.join(", ")}`);
  for (const { file, pattern } of unmatched) lines.push(`${file}: "${pattern}" in "covers" matches no tracked file.`);
  console.log(lines.join("\n"));
}
