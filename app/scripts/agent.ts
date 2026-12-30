// The scripted agent of the tests, for a page that somebody looks at: slow enough to follow, and with words that fit.
import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import type { Request, Response } from "../../factory/src/agents/adapter.ts";
import { isTable, isText } from "../../factory/src/guards.ts";
import fake from "../../factory/test/fake.ts";

/** `goal` in the scenario of a thread takes the place of what the tests say. */
function goalOf(): string {
  const scenario: unknown = JSON.parse(readFileSync(join(process.env.SCENARIO ?? "", "scenario.json"), "utf8"));
  return isTable(scenario) && isText(scenario.goal) ? scenario.goal : "It works as you asked";
}

export default async function agent(r: Request): Promise<Response> {
  await Bun.sleep(1000);
  const answer = await fake(r);
  // A change to a finished thread: what is done stays in the plan, and the scripted Planner knows nothing of it.
  const old = /^## The plan so far\n([^]*?)\n+## Revise it$/m.exec(r.prompt)?.[1];
  const done = old && /^## Task 1: .*$/m.exec(old)?.[0];
  const plan = join(r.cwd, ".lazyass", "plan.md");
  if (r.agent === "planner" && done && !readFileSync(plan, "utf8").includes(done))
    writeFileSync(plan, `${old}\n\n## Task ${old.split("\n## Task ").length}: Make the change\nAs you asked.\n`);
  // For what is started or changed from the page nothing is scripted, and a change that builds nothing gets stuck.
  if (r.agent === "builder" && basename(process.env.SCENARIO ?? "") === "scenario")
    writeFileSync(join(r.cwd, `${basename(r.cwd)}.txt`), `Built at ${Date.now()}.\n`);
  if (r.agent !== "dispatcher" || r.permissions.allow.includes("Edit(./.lazyass/reply.md)")) return answer;
  const file = join(r.cwd, ".lazyass", "spec.md");
  const chosen = /Use `(\w+)`\. It was chosen/.exec(r.prompt)?.[1];
  let spec = readFileSync(file, "utf8").replace("## Goal\nAdd the feature", () => `## Goal\n${goalOf()}`);
  if (chosen && chosen !== "quick") spec = spec.replace("## Recipe\nquick", `## Recipe\n${chosen}: you chose it`);
  // What is started from the page is called what was asked for, if that is short enough for a title.
  const request = /^## Request\n([^]*?)\n+## Recipe$/m.exec(spec)?.[1] ?? "";
  if (!spec.includes("\n## Title\n")) spec = `${spec.trimEnd()}\n\n## Title\n${request.replace(/\.$/, "")}\n`;
  writeFileSync(file, spec);
  return answer;
}
