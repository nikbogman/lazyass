#!/usr/bin/env bun
import { app } from "./commands/app.ts";
import { cancel } from "./commands/cancel.ts";
import { clean } from "./commands/clean.ts";
import { install } from "./commands/install.ts";
import { map } from "./commands/map.ts";
import { pause, resume } from "./commands/pause.ts";
import { run } from "./commands/run.ts";
import { USAGE } from "./commands/shared.ts";
import { start } from "./commands/start.ts";
import { status } from "./commands/status.ts";
import { steer } from "./commands/steer.ts";
import { updateFeature } from "./commands/update.ts";
import { messageOf } from "./errors.ts";

const commands: Record<string, (args: string[]) => unknown> = {
  start,
  status,
  steer,
  pause,
  resume,
  cancel,
  update: updateFeature,
  clean,
  run,
  map,
  app,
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
