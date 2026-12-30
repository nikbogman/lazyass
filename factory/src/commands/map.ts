// `lazyass map`.
import { parseArgs } from "node:util";

import { projectOf } from "../actions/start.ts";
import { mapCheck } from "../app-checks/map-check.ts";
import { mapStatus } from "../app-checks/map.ts";
import { projectFolder, USAGE } from "./shared.ts";

export async function map(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { project: { type: "string" } } });
  const [sub, ...files] = positionals;
  if (sub !== undefined && sub !== "check") throw new Error(USAGE);
  const project = await projectOf(projectFolder(values.project));
  await (sub ? mapCheck(project, files) : mapStatus(project));
}
