// Checking the feature map against the app, outside a feature.
import { mkdirSync, realpathSync, rmSync } from "node:fs";
import { basename, join } from "node:path";

import type { Response } from "../agents/adapter.ts";
import { callAgent } from "../agents/agents.ts";
import { parseMapReport } from "../agents/parse.ts";
import { mapperPermissions } from "../agents/permissions.ts";
import { blocks } from "../agents/prompt.ts";
import { lockFile } from "../lock.ts";
import { home } from "../paths.ts";
import { killChildren, tail } from "../process.ts";
import { logTo } from "../state.ts";
import { findBrowser } from "./chromium.ts";
import { featureFiles, mapOf } from "./map.ts";
import { browserMcp, removeProfile, startApp } from "./start-app.ts";

type Listener = { limit: (until: number) => Promise<void>; report: (report: string, shots: string) => void };

/** Asks the mapper about these files, and once more if its report is refused. Returns the report. */
async function askMapper(files: string[], map: string, ask: (prompt: string) => Promise<Response>) {
  const list = files.map((f) => `- \`${map}/${f}\``).join("\n");
  const task = `## Feature map\n\`${map}/\`, starting at \`${map}/README.md\`.\n\n## Files to check\n${list}`;
  for (let rejected: string | undefined; ;) {
    const prompt = blocks(task, rejected && `## Your last report was rejected\n${rejected}`);
    const r = await ask(prompt);
    if (!r.ok) throw new Error(`The mapper failed: ${tail(r.text, 1000)}`);
    const out = parseMapReport(r.text);
    if ("report" in out) return out.report;
    if (rejected) throw new Error(`The mapper's report was rejected twice. ${out.error}\nIt said:\n${tail(r.text)}`);
    rejected = out.error;
  }
}

/** The files to check: those that were named, or all. */
function chosen(dir: string, map: string, only: string[]): string[] {
  const files = featureFiles(dir);
  const unknown = only.filter((f) => !files.includes(f));
  if (unknown.length)
    throw new Error(`Not a feature file in ${map}/: ${unknown.join(", ")}. There are: ${files.join(", ") || "none"}.`);
  if (!files.length) throw new Error(`${map}/ has no feature files yet. Make them with the factory-map skill.`);
  return only.length ? [...new Set(only)] : files;
}

/**
 * Starts the app in the project folder itself and has the mapper compare the map with it. Writes nothing there.
 * `on.report` gets the report as soon as it is there, and the folder with the screenshots.
 */
export async function mapCheck(folder: string, only: string[], on: Listener) {
  const project = realpathSync.native(folder); // "./**" rules don't match through a link or a short name
  const { map, start, hosts, config } = mapOf(project);
  const files = chosen(join(project, map), map, only);
  findBrowser();

  const hash = new Bun.CryptoHasher("sha1").update(project).digest("hex").slice(0, 8);
  const dir = join(home(), "maps", `${basename(project)}-${hash}`);
  mkdirSync(dir, { recursive: true });
  const held = lockFile(join(dir, "lock.db"), 0);
  if (!held) throw new Error(`A map check of ${project} is already running.`);
  const [shots, profile, appLog] = [join(dir, "screenshots"), join(dir, "browser"), join(dir, "app.log")];
  try {
    const allowed = await mapperPermissions(project, config);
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
      const job = { cwd: project, permissions: allowed, mcp, min: config.level };
      const record = (call: object) => logTo(join(dir, "log.jsonl"), call);
      const ask = (prompt: string) => callAgent("mapper", { prompt, ...job }, record, on.limit);
      on.report(await askMapper(files, map, ask), shots);
    } finally {
      await app.stop();
      removeProfile(profile);
      for (const signal of signals) process.off(signal, interrupted);
    }
  } finally {
    held.close();
  }
}
