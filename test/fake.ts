// Scripted agents. SCENARIO is a folder: scenario.json says what each call does, calls.jsonl records them.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Request, Response } from "../src/adapter.ts";

type Step = { write?: Record<string, string>; delete?: string[]; commit?: boolean };
type Build = Step & { steps?: Step[]; hang?: boolean; fail?: string };
/** What a Planner or Reviewer writes; null writes nothing. */
type Answer = string | null | { hang: true };

export const PLAN = "## Files\n- feature.txt\n- part.txt\n\n## Task 1: Write the feature\nPut done in feature.txt.\n\n## Task 2: Add the second part\nWrite part.txt.\n";

export default async function fake(r: Request): Promise<Response> {
  const dir = process.env.SCENARIO!;
  const scenario = JSON.parse(readFileSync(join(dir, "scenario.json"), "utf8"));
  const calls = join(dir, "calls.jsonl");
  const before = existsSync(calls) ? readFileSync(calls, "utf8").split("\n").filter((l) => l.includes(`"agent":"${r.agent}"`)).length : 0;
  appendFileSync(calls, JSON.stringify(r) + "\n");
  const done: Response = { ok: true, text: "I did it, all checks pass.", model: "fake", usage: { output_tokens: 1 }, costUsd: 0, denials: [] };

  const hang = async () => {
    const child = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1000)"], { windowsHide: true });
    writeFileSync(join(dir, "child.pid"), String(child.pid));
    await child.exited;
  };

  if (r.agent === "planner" || r.agent === "reviewer") {
    const [key, file, fallback] = r.agent === "planner" ? ["plan", "plan.md", PLAN] : ["review", "findings.md", "No findings\n"];
    const answer: Answer = scenario[key]?.[before] === undefined ? fallback : scenario[key][before];
    if (typeof answer === "string") writeFileSync(join(r.cwd, ".lazyass", file), answer);
    else if (answer) await hang();
    return done;
  }

  if (r.agent === "dispatcher") {
    const kind = scenario.dispatch?.[before] ?? "ok";
    const request = /## Request \(the user's exact words\)\n([\s\S]*?)(\n\n## |$)/.exec(r.prompt)![1];
    const verdict =
      kind === "question" ? "question: Delete the old scores too? Recommended: no" : kind === "feature" ? "feature: it has two parts" : "quick";
    const rest = kind === "ok" || kind === "feature" ? "## Goal\nAdd the feature\n\n## Out of scope\nNothing else\n\n## Assumptions\nNone\n\n## Done when\n- [ ] feature.txt says done\n" : "";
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
      // The same content again is no change.
      if (Bun.spawnSync(["git", "diff", "--cached", "--quiet"], { cwd: r.cwd, windowsHide: true }).exitCode !== 0)
        git("commit", "-q", "-m", `work on ${paths.join(" ")}`);
    }
  }
  if (build.hang) await hang();
  return build.fail ? { ...done, ok: false, text: build.fail } : done;
}
