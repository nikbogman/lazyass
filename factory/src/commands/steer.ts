// `lazyass steer`.
import { parseArgs } from "node:util";

import { existing, isReading } from "../actions/shared.ts";
import { steer as steerFeature, type Steered } from "../actions/steer.ts";
import { alive } from "../lock.ts";
import { queuedText, reviveApart, userWords } from "./shared.ts";

function said(name: string, kind: Steered["kind"]): string {
  switch (kind) {
    case "paused":
      return `message saved. It is applied on: lazyass resume ${name}`;
    case "paused_reading":
      return `message saved. It is read now, and the thread stays paused until: lazyass resume ${name}`;
    case "continuing":
      return "message saved; continuing.";
    case "queued":
      return `message saved; queued: ${queuedText()}`;
    case "in_queue":
      return "message saved. It is queued, and reads it once it runs.";
    case "running":
      return "message saved. It is read now, while the work goes on.";
    case "after_spec":
      return "message saved. It is read once the first spec is written.";
    case "unread":
      return "message saved. It is not read now: the Dispatcher failed. It is read when the thread goes on.";
    case "dead":
      return `message saved, but the run stopped unexpectedly. Continue with: lazyass resume ${name}`;
  }
}

export async function steer(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { wait: { type: "boolean" } } });
  const [first, ...rest] = positionals;
  const { name } = existing(first); // before stdin is read
  const { id, kind } = await steerFeature({ name, words: await userWords(rest) });
  console.log(`[${name}] ${said(name, kind)}`);

  if (!values.wait) return;
  for (;;) {
    const s = existing(name);
    const live = s.status === "running" && alive(s);
    if (s.status === "queued" && !alive(s)) await reviveApart(name);
    const reading = isReading(s);
    const done = existing(name); // read after probing: the run may have just ended
    const message = done.messages?.find((m) => m.id === id);
    if (message) return console.log(`[${name}] ${message.reply}`);
    if (
      (done.status === "paused" && !reading && !done.unread) ||
      (s.status === "running" && !live && done.status === "running")
    )
      return;
    if (done.unread && (done.status === "running" || (done.status === "paused" && !reading)))
      throw new Error(`[${name}] the message was not read: the Dispatcher failed. See: lazyass status ${name}`);
    if (!["running", "waiting", "queued", "paused"].includes(done.status))
      throw new Error(`[${name}] is ${done.status}; the message was not handled. See: lazyass status ${name}`);
    await Bun.sleep(300);
  }
}
