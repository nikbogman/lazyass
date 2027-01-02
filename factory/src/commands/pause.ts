// `lazyass pause` and `lazyass resume`.
import { parseArgs } from "node:util";

import { pause as pauseFeature, type Paused, resume as resumeFeature, type Resumed } from "../actions/pause.ts";
import { existing } from "../actions/shared.ts";
import { alive } from "../lock.ts";
import { queuedText } from "./shared.ts";

function pauseText(name: string, r: Paused): string {
  switch (r.kind) {
    case "paused":
      return `paused. Continue with: lazyass resume ${name}`;
    case "pausing":
      return "pausing after this task.";
    case "already_paused":
      return `is already paused. Continue with: lazyass resume ${name}`;
    case "already_pausing":
      return "is already pausing after this task.";
    case "waiting":
      return `is waiting for an answer, so nothing is running. Answer with: lazyass steer ${name} <words>`;
    case "not_running":
      return `is ${r.status}: nothing to pause.`;
  }
}

export async function pause(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { now: { type: "boolean" } } });
  const [name = ""] = positionals;
  let result = await pauseFeature({ name, now: values.now ?? false });
  if (result.kind === "pausing" && result.atLimit) {
    while (existing(name).status === "running" && alive(existing(name))) await Bun.sleep(100);
    result = { kind: "paused" };
  }
  console.log(`[${name}] ${pauseText(name, result)}`);
}

function resumeText(name: string, r: Resumed): string {
  switch (r.kind) {
    case "resumed":
      return "resumed.";
    case "queued":
      return `queued: ${queuedText()}`;
    case "already_queued":
      return `is already queued: ${queuedText()}`;
    case "pause_withdrawn":
      return "will not pause.";
    case "waiting":
      return `is not paused: it waits for an answer. Answer with: lazyass steer ${name} <words>`;
    case "not_paused":
      return `is not paused: it is ${r.status}.`;
  }
}

export async function resume(args: string[]) {
  const [name = ""] = args;
  console.log(`[${name}] ${resumeText(name, await resumeFeature({ name }))}`);
}
