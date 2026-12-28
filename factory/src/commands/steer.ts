// `lazyass steer`.
import { parseArgs } from "node:util";

import { leave, mailLock } from "../run/mail.ts";
import { alive } from "../state.ts";
import { existing, restart, userWords } from "./shared.ts";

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
    if (s.status === "stuck" && s.reason?.includes("Handover failed:"))
      throw new Error(
        `[${name}] is stuck and can't be steered. Fix the problem in \`lazyass status ${name}\`, then: lazyass run ${name}`,
      );
    if (s.status === "done" || s.status === "stuck" || s.status === "cancelled")
      throw new Error(
        `[${name}] is ${s.status} and can't be steered. Start a new feature: lazyass start --name <new-name> <what to do>`,
      );
    id = leave(name, words);
    if (s.status === "paused") console.log(`[${name}] message saved. It is applied on: lazyass resume ${name}`);
    else if (s.status === "waiting") {
      restart(name, "waiting");
      console.log(`[${name}] message saved; continuing.`);
    } else if (alive(s)) console.log(`[${name}] message saved. It is read before the next step.`);
    else console.log(`[${name}] message saved, but the run stopped unexpectedly. Continue with: lazyass run ${name}`);
  } finally {
    mail.close();
  }

  if (!values.wait) return;
  for (;;) {
    const s = existing(name);
    const live = s.status === "running" && alive(s);
    const done = existing(name); // read after probing: the run may have just ended
    const message = done.messages?.find((m) => m.id === id);
    if (message) return console.log(`[${name}] ${message.reply}`);
    if (done.status === "paused" || (s.status === "running" && !live && done.status === "running")) return;
    if (done.status !== "running" && done.status !== "waiting")
      throw new Error(`[${name}] is ${done.status}; the message was not handled. See: lazyass status ${name}`);
    await Bun.sleep(300);
  }
}
