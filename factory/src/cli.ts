#!/usr/bin/env bun
import { cancel, map, pause, resume, run, start, status, steer, USAGE } from "./commands.ts";
import { install } from "./install.ts";
import { messageOf } from "./state.ts";

const commands: Record<string, (args: string[]) => unknown> = {
  start,
  status,
  steer,
  pause,
  resume,
  cancel,
  run,
  map,
  install,
};

const [name = "", ...args] = process.argv.slice(2);
try {
  const command = commands[name];
  if (!command) throw new Error(USAGE);
  await command(args);
} catch (e) {
  console.error(messageOf(e));
  process.exit(1);
}
