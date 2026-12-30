// The feature map outside a feature: how far it is behind the code, and checking it against the app.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { basename, join } from "node:path";

import type { Permissions } from "../agents/adapter.ts";
import { callAgent } from "../agents/agents.ts";
import { parseMapReport } from "../agents/parse.ts";
import { NEVER, secretRules } from "../agents/permissions.ts";
import { blocks, tail } from "../agents/prompt.ts";
import { type Config, loadConfig } from "../config.ts";
import { git, zlist } from "../git.ts";
import { lockFile } from "../lock.ts";
import { home, worktreeDir } from "../paths.ts";
import { killChildren } from "../process.ts";
import { logTo, type State } from "../state.ts";
import { findBrowser } from "./browser.ts";
import { browserMcp, removeProfile, startApp } from "./verify.ts";

/** The feature files: every Markdown file of the map but its index. */
const featureFiles = (dir: string) =>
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

function mapOf(project: string): NonNullable<Config["verify"]> & { config: Config } {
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

/** The user's working copy holds what a worktree doesn't: every git-ignored file, `.env` and the like. None is read. */
async function permissions(project: string, config: Config): Promise<Permissions> {
  // ponytail: one rule per ignored file or folder, on the command line. Very many would pass Windows' 32k limit.
  const ignored = zlist(await git(project, ["ls-files", "-z", "-o", "-i", "--exclude-standard", "--directory"]));
  return {
    tools: ["Read", "Glob", "Grep"],
    allow: ["Read(./**)"],
    deny: [
      ...NEVER,
      ...secretRules({ config }),
      ...ignored.map((p) => p.replace(/\/$/, "")).flatMap((p) => [`Read(./${p})`, `Read(./${p}/**)`]),
    ],
  };
}

async function waitHere(until: number) {
  // stdout is the report
  console.error(
    `Waiting for a Claude usage limit, until ${new Date(until).toLocaleString()}. It then continues by itself; Ctrl+C stops it.`,
  );
  while (Date.now() < until) await Bun.sleep(200); // by the clock: a laptop that slept carries on
}

/** Starts the app in the project folder itself and has the mapper compare the map with it. Writes nothing there. */
export async function mapCheck(folder: string, only: string[]) {
  const project = realpathSync.native(folder); // "./**" rules don't match through a link or a short name
  const { map, start, hosts, config } = mapOf(project);
  const files = featureFiles(join(project, map));
  const unknown = only.filter((f) => !files.includes(f));
  if (unknown.length)
    throw new Error(`Not a feature file in ${map}/: ${unknown.join(", ")}. There are: ${files.join(", ") || "none"}.`);
  const checked = only.length ? [...new Set(only)] : files;
  if (!checked.length) throw new Error(`${map}/ has no feature files yet. Make them with the factory-map skill.`);
  findBrowser();

  const dir = join(
    home(),
    "maps",
    `${basename(project)}-${new Bun.CryptoHasher("sha1").update(project).digest("hex").slice(0, 8)}`,
  );
  mkdirSync(dir, { recursive: true });
  const held = lockFile(join(dir, "lock.db"), 0);
  if (!held) throw new Error(`A map check of ${project} is already running.`);
  const [shots, profile, appLog] = [join(dir, "screenshots"), join(dir, "browser"), join(dir, "app.log")];
  try {
    const allowed = await permissions(project, config);
    rmSync(shots, { recursive: true, force: true });
    const app = await startApp(project, appLog, start);
    const end = async () => {
      await killChildren();
      await app.stop();
      removeProfile(profile);
      process.exit(130);
    };
    const interrupted = () => void end();
    const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
    for (const signal of signals) process.on(signal, interrupted);
    try {
      if ("failure" in app)
        throw new Error(`The app did not start with "${start}". ${app.failure}\nThe whole log: ${appLog}`);
      const mcp = browserMcp({ url: app.url, hosts, shots, profile });
      const task = `## Feature map\n\`${map}/\`, starting at \`${map}/README.md\`.\n\n## Files to check\n${checked.map((f) => `- \`${map}/${f}\``).join("\n")}`;
      let rejected: string | undefined;
      for (;;) {
        const prompt = blocks(task, rejected && `## Your last report was rejected\n${rejected}`);
        const r = await callAgent(
          "mapper",
          { prompt, cwd: project, permissions: allowed, mcp, min: config.level },
          (call) => logTo(join(dir, "log.jsonl"), call),
          waitHere,
        );
        if (!r.ok) throw new Error(`The mapper failed: ${tail(r.text, 1000)}`);
        const out = parseMapReport(r.text);
        if ("report" in out) return console.log(`${out.report}\n\nScreenshots: ${shots}`);
        if (rejected)
          throw new Error(`The mapper's report was rejected twice. ${out.error}\nIt said:\n${tail(r.text)}`);
        rejected = out.error;
      }
    } finally {
      await app.stop();
      removeProfile(profile);
      for (const signal of signals) process.off(signal, interrupted);
    }
  } finally {
    held.close();
  }
}
