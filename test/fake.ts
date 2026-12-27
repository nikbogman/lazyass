// Scripted agents. SCENARIO is a folder: scenario.json says what each call does, calls.jsonl records them.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Request, Response } from "../src/adapter.ts";

type Step = { write?: Record<string, string>; delete?: string[]; commit?: boolean };
type Build = Step & { steps?: Step[]; hang?: boolean; fail?: string };

export default async function fake(r: Request): Promise<Response> {
  const dir = process.env.SCENARIO!;
  const scenario = JSON.parse(readFileSync(join(dir, "scenario.json"), "utf8"));
  const calls = join(dir, "calls.jsonl");
  const before = existsSync(calls) ? readFileSync(calls, "utf8").split("\n").filter((l) => l.includes(`"agent":"${r.agent}"`)).length : 0;
  appendFileSync(calls, JSON.stringify(r) + "\n");
  const done: Response = { ok: true, text: "I did it, all checks pass.", model: "fake", usage: { output_tokens: 1 }, costUsd: 0, denials: [] };

  if (r.agent === "dispatcher") {
    const kind = scenario.dispatch?.[before] ?? "ok";
    const request = /## Request \(the user's exact words\)\n([\s\S]*?)(\n\n## |$)/.exec(r.prompt)![1];
    const verdict = kind === "question" ? "question: Delete the old scores too? Recommended: no" : "quick";
    const rest = kind === "ok" ? "## Goal\nAdd the feature\n\n## Out of scope\nNothing else\n\n## Assumptions\nNone\n\n## Done when\n- [ ] feature.txt says done\n" : "";
    mkdirSync(join(r.cwd, ".lazyass"), { recursive: true });
    writeFileSync(join(r.cwd, ".lazyass", "spec.md"), `## Request\n${request}\n\n## Recipe\n${verdict}\n\n${rest}`);
    return done;
  }

  const build: Build = scenario.build?.[before] ?? { write: { "feature.txt": "done" }, commit: true };
  const git = (...args: string[]) => {
    const p = Bun.spawnSync(["git", ...args], { cwd: r.cwd, windowsHide: true });
    if (p.exitCode !== 0) throw new Error(p.stderr.toString());
  };
  for (const step of build.steps ?? [build]) {
    const paths = [...Object.keys(step.write ?? {}), ...(step.delete ?? [])];
    for (const [path, text] of Object.entries(step.write ?? {})) {
      mkdirSync(dirname(join(r.cwd, path)), { recursive: true });
      writeFileSync(join(r.cwd, path), text);
    }
    for (const path of step.delete ?? []) rmSync(join(r.cwd, path));
    if (step.commit) {
      git("add", "-f", "-A", "--", ...paths);
      git("commit", "-q", "-m", `work on ${paths.join(" ")}`);
    }
  }
  if (build.hang) {
    const child = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1000)"], { windowsHide: true });
    writeFileSync(join(dir, "child.pid"), String(child.pid));
    await child.exited;
  }
  return build.fail ? { ...done, ok: false, text: build.fail } : done;
}
