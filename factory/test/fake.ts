// Scripted agents. SCENARIO is a folder: scenario.json says what each call does, calls.jsonl records them.
// `title` in it is what the Dispatcher calls the work (`newTitle`: after a change), and `question` is what it asks in a spec.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { Request, Response, ToolCall } from "../src/agents/adapter.ts";
import { exec } from "../src/process.ts";

type Step = { write?: Record<string, string>; delete?: string[]; commit?: boolean };
/**
 * `gate`: wait for the test (see `atGate` in helpers.ts). `limit`: fail at the usage limit, which resets in so many ms.
 * `tools`: what it says that it does, one after the other, each held at its own gate.
 */
type Control = { gate?: string; limit?: number; hang?: boolean; tools?: (ToolCall & { gate?: string })[] };
type Build = Step & Control & { steps?: Step[]; fail?: string };
/** What a Planner, Explorer or Reviewer writes; null writes nothing. */
type Answer = string | null | (Control & { text?: string });
export const CAUSE =
  "## Cause\nfeature.txt:1 says bad instead of done.\n\n## Effect\nThe user sees bad.\n\n## Test\nExpect done in feature.txt.\n\n## Shared by\nNone\n";

export const REMOVALS =
  "## Remove\n- old.txt: nothing reads it. Tests: missing\n\n## Unsure\nNone\n\n## Missing tests\n- Expect feature.txt to stay as it is.\n";

export const PLAN =
  "## Files\n- feature.txt\n- part.txt\n\n## Depends on\nNone\n\n## Task 1: Write the feature\nPut done in feature.txt.\n\n## Task 2: Add the second part\nWrite part.txt.\n";

export const REPORT = "## Tried\n- Opened the list: it says done.\n\n## Already broken\nNone\n\n## Not tested\nNone\n";

export const MAP_REPORT =
  "## Matches\n- list.md: the list shows.\n\n## Map is wrong\nNone\n\n## App is broken\nNone\n\n## Not tested\nNone\n";

export default async function fake(r: Request): Promise<Response> {
  const dir = process.env.SCENARIO!;
  const scenario = JSON.parse(readFileSync(join(dir, "scenario.json"), "utf8"));
  const calls = join(dir, "calls.jsonl");
  const replying = r.permissions.allow.includes("Edit(./.lazyass/reply.md)");
  const before = existsSync(calls)
    ? readFileSync(calls, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Request)
        .filter((c) => c.agent === r.agent && c.permissions.allow.includes("Edit(./.lazyass/reply.md)") === replying)
        .length
    : 0;
  appendFileSync(calls, JSON.stringify(r) + "\n");
  const done: Response = {
    ok: true,
    text: "I did it, all checks pass.",
    model: "fake",
    usage: { output_tokens: 1 },
    costUsd: 0,
    denials: [],
  };

  // A process of its own, started and stopped as the adapter's is. It says which one it is.
  const hang = async () => {
    const script = `require("fs").writeFileSync(${JSON.stringify(join(dir, "child.pid"))}, String(process.pid)); setInterval(() => {}, 1000);`;
    await exec([process.execPath, "-e", script], { cwd: dir, timeoutMs: 600_000, signal: r.signal });
  };
  const killed = (): Response => ({ ...done, ok: false, text: "killed" });
  /** The limited answer, if this call is one. */
  const held = async (gate: string) => {
    writeFileSync(join(dir, `at-${gate}`), "");
    while (!existsSync(join(dir, `go-${gate}`)) && !r.signal?.aborted) await Bun.sleep(50);
  };
  const control = async (c: Control): Promise<Response | undefined> => {
    for (const { gate, ...call } of c.tools ?? []) {
      r.onTool?.(call);
      if (gate) await held(gate);
    }
    if (c.gate) await held(c.gate);
    if (c.limit) return { ...done, ok: false, text: "You've hit your session limit", resetsAt: Date.now() + c.limit };
    if (c.hang) await hang();
    if (r.signal?.aborted) return killed();
  };

  if (r.agent === "mapper") {
    const browser = JSON.parse(r.mcp!.command.at(-1)!);
    appendFileSync(
      join(dir, "app.jsonl"),
      JSON.stringify({ ...browser, page: await (await fetch(browser.url)).text() }) + "\n",
    );
    const answer: Answer = scenario.map?.[before] ?? MAP_REPORT;
    const o = typeof answer === "string" ? { text: answer } : answer!;
    return (await control(o)) ?? { ...done, text: o.text ?? MAP_REPORT };
  }

  if (r.agent === "verifier") {
    // What the browser server would be given. The app has to be up while the Verifier runs.
    const browser = JSON.parse(r.mcp!.command.at(-1)!);
    appendFileSync(
      join(dir, "app.jsonl"),
      JSON.stringify({ ...browser, page: await (await fetch(browser.url)).text() }) + "\n",
    );
    const answer: Answer | (Control & { text?: string; shot?: false; fail?: string }) =
      scenario.verify?.[before] ?? REPORT;
    const o =
      typeof answer === "string"
        ? { text: answer }
        : (answer as Control & { text?: string; shot?: false; fail?: string });
    if (o.shot !== false) {
      mkdirSync(browser.shots, { recursive: true });
      writeFileSync(join(browser.shots, `shot-${before}.png`), "PNG");
    }
    const limited = await control(o);
    if (limited) return limited;
    if (o.fail) return { ...done, ok: false, text: o.fail };
    writeFileSync(join(r.cwd, ".lazyass", "verified.md"), o.text ?? REPORT);
    return done;
  }

  if (r.agent === "planner" || r.agent === "explorer" || r.agent === "reviewer") {
    // Asked only of a project with `verify`. `visible: false` in the scenario: nothing to see.
    const visible = r.prompt.includes("## Visible")
      ? `## Visible\n${scenario.visible === false ? "no: only an internal change" : "yes: the list"}\n\n`
      : "";
    const listing = r.permissions.allow.includes("Edit(./.lazyass/removals.md)");
    const [key, file, fallback] = {
      planner: ["plan", "plan.md", PLAN.replace("## Task 1", `${visible}## Task 1`)],
      explorer: listing ? ["removals", "removals.md", REMOVALS] : ["cause", "cause.md", `${CAUSE}\n${visible}`],
      reviewer: ["review", "findings.md", "No findings\n"],
    }[r.agent] as [string, string, string];
    const answer: Answer = scenario[key]?.[before] === undefined ? fallback : scenario[key][before];
    const object = typeof answer === "object" ? answer : undefined;
    const limited = object && (await control(object));
    if (limited) return limited;
    const text =
      typeof answer === "string" ? answer : (object?.text ?? (object?.gate || object?.limit ? fallback : undefined));
    if (text !== undefined) writeFileSync(join(r.cwd, ".lazyass", file), text);
    return done;
  }

  const spec = (request: string, verdict: string, goal = "Add the feature", title?: string) =>
    `## Request\n${request}\n\n## Recipe\n${verdict}\n\n${title === undefined ? "" : `## Title\n${title}\n\n`}## Goal\n${goal}\n\n## Out of scope\nNothing else\n\n## Assumptions\nNone\n\n## Done when\n- [ ] feature.txt says done\n`;

  // `reply`: "change", "stop" (a change that stops the step), "answer: ...", "question: ...", or the whole file.
  if (replying) {
    let answer: Answer = scenario.reply?.[before] === undefined ? "change" : scenario.reply[before];
    if (answer && typeof answer === "object") {
      const limited = await control(answer);
      if (limited) return limited;
      answer = answer.text ?? "change";
    }
    if (answer === null) return done;
    const request = /## Request \(the user's exact words\)\n([\s\S]*?)(\n\n## |$)/.exec(r.prompt)![1]!;
    const [, kind, rest] = /^(change|stop|answer|question)(?:: ([\s\S]*))?$/.exec(answer) ?? [];
    const recipe = /A changed spec uses `(\w+)`/.exec(r.prompt)?.[1] ?? "quick";
    const text =
      kind === "change" || kind === "stop"
        ? `## Change\nWill do: ${rest ?? "the new way"}\n\n${kind === "stop" ? "## Current step\nstop\n\n" : ""}${spec(request, recipe, rest ?? "The new way", scenario.newTitle)}`
        : kind === "answer"
          ? `## Answer\n${rest}\n`
          : kind === "question"
            ? `## Question\n${rest}\n`
            : answer;
    writeFileSync(join(r.cwd, ".lazyass", "reply.md"), text);
    return done;
  }

  if (r.agent === "dispatcher") {
    let kind = scenario.dispatch?.[before] ?? "ok";
    if (typeof kind === "object") {
      await control(kind);
      kind = kind.kind;
    }
    const request = /## Request \(the user's exact words\)\n([\s\S]*?)(\n\n## |$)/.exec(r.prompt)![1];
    const verdict =
      kind === "question"
        ? `question: ${scenario.question ?? "Delete the old scores too? Recommended: no"}`
        : kind === "feature"
          ? "feature: it has two parts"
          : kind === "bugfix"
            ? "bugfix: it used to work"
            : kind === "cleanup"
              ? "cleanup: it is unused"
              : kind === "too big"
                ? "too big: it is five apps"
                : "quick";
    const rest =
      kind === "ok" || kind === "feature" || kind === "bugfix" || kind === "cleanup"
        ? "## Goal\nAdd the feature\n\n## Out of scope\nNothing else\n\n## Assumptions\nNone\n\n## Done when\n- [ ] feature.txt says done\n"
        : "";
    const title = scenario.title === undefined ? "" : `## Title\n${scenario.title}\n\n`;
    mkdirSync(join(r.cwd, ".lazyass"), { recursive: true });
    writeFileSync(
      join(r.cwd, ".lazyass", "spec.md"),
      `## Request\n${request}\n\n## Recipe\n${verdict}\n\n${title}${rest}`,
    );
    return done;
  }

  const build: Build = scenario.build?.[before] ?? { write: { "feature.txt": "done" }, commit: true };
  const limited = build.limit ? await control({ gate: build.gate, limit: build.limit }) : undefined;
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
  if (limited) return limited; // after the writes: a limited Builder leaves work behind
  const stopped = await control({ gate: build.gate, hang: build.hang, tools: build.tools });
  return stopped ?? (build.fail ? { ...done, ok: false, text: build.fail } : done);
}
