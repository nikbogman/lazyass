// `lazyass app`. The page is a package of its own that builds on this one, so nothing here imports it: only this
// command loads it, and every other one works without it.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { isTable } from "../guards.ts";
import { REPO } from "../paths.ts";

const isLoaded = (v: unknown): v is { main: (args: string[]) => Promise<void> } =>
  isTable(v) && typeof v.main === "function";

export async function app(args: string[]) {
  const dir = join(REPO, "app");
  if (!existsSync(join(dir, "node_modules")))
    throw new Error(`The page needs its packages first. Install them with: bun install --cwd "${dir}"`);
  const loaded: unknown = await import(pathToFileURL(join(dir, "server", "main.ts")).href);
  if (!isLoaded(loaded)) throw new Error(`${dir} is damaged.`);
  await loaded.main(args);
}
