// `lazyass steer`.
import { parseArgs } from "node:util";

import { leave, mailLock } from "../run/mail.ts";
import { places } from "../run/queue.ts";
import { alive } from "../state.ts";
import { existing, handoverFailed, queuedText, restart, reviveApart, userWords } from "./shared.ts";

export async function steer(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { wait: { type: "boolean" } } });
  const [first, ...rest] = positionals;
  const { name } = existing(first);
  const words = await userWords(rest);
  if (!words) throw new Error(`What should [${name}] be told? lazyass steer ${name} <words | ->`);

  const mail = mailLock(name);
  let id: string;
  try {
    const s = existing(name);
    if (handoverFailed(s))
      throw new Error(
        `[${name}] is stuck and can't be steered. Fix the problem in \`lazyass status ${name}\`, then: lazyass resume ${name}`,
      );
    if (s.status === "done" || s.status === "stuck" || s.status === "cancelled")
      throw new Error(
        `[${name}] is ${s.status} and can't be steered. Start a new feature: lazyass start --name <new-name> <what to do>`,
      );
    if (s.status === "waiting") places(); // an answer needs a place: a wrong config.toml refuses it unsaved
    id = leave(name, words);
    if (s.status === "paused") console.log(`[${name}] message saved. It is applied on: lazyass resume ${name}`);
    else if (s.status === "waiting") {
      const queued = restart(name, "waiting") === "queued";
      console.log(`[${name}] message saved; ${queued ? `queued: ${queuedText()}` : "continuing."}`);
    } else if (s.status === "queued") console.log(`[${name}] message saved. It is queued, and reads it once it runs.`);
    else if (alive(s)) console.log(`[${name}] message saved. It is read before the next step.`);
    else
      console.log(`[${name}] message saved, but the run stopped unexpectedly. Continue with: lazyass resume ${name}`);
  } finally {
    mail.close();
  }

  if (!values.wait) return;
  for (;;) {
    const s = existing(name);
    const live = s.status === "running" && alive(s);
    if (s.status === "queued" && !alive(s)) await reviveApart(name);
    const done = existing(name); // read after probing: the run may have just ended
    const message = done.messages?.find((m) => m.id === id);
    if (message) return console.log(`[${name}] ${message.reply}`);
    if (done.status === "paused" || (s.status === "running" && !live && done.status === "running")) return;
    if (done.status !== "running" && done.status !== "waiting" && done.status !== "queued")
      throw new Error(`[${name}] is ${done.status}; the message was not handled. See: lazyass status ${name}`);
    await Bun.sleep(300);
  }
}
