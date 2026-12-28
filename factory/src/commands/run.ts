// `lazyass run`.

import { run as runFeature } from "../run/run.ts";
import { existing } from "./shared.ts";
import { summary } from "./status.ts";

/** What `launch` starts. */
export async function run(args: string[]) {
  const { name } = existing(args[0]);
  await runFeature(name);
  console.log(summary(existing(name)));
}
