// Checking the feature map against the app, outside a feature.
import { mkdirSync, realpathSync, rmSync } from "node:fs";
import { basename, join } from "node:path";

import type { Permissions } from "../agents/adapter.ts";
import { callAgent } from "../agents/agents.ts";
import { parseMapReport } from "../agents/parse.ts";
import { NEVER, secretRules } from "../agents/permissions.ts";
import { blocks, tail } from "../agents/prompt.ts";
import type { Config } from "../config.ts";
import { git, zlist } from "../git.ts";
import { lockFile } from "../lock.ts";
import { home } from "../paths.ts";
import { killChildren } from "../process.ts";
import { logTo } from "../state.ts";
import { findBrowser } from "./chromium.ts";
import { featureFiles, mapOf } from "./map.ts";
import { browserMcp, removeProfile, startApp } from "./start-app.ts";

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
