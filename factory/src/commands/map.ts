// `lazyass map`.
import { parseArgs } from "node:util";

import { projectOf } from "../actions/start.ts";
import { mapCheck } from "../app-checks/map-check.ts";
import { drift, mapOf } from "../app-checks/map.ts";
import { projectFolder, USAGE } from "./shared.ts";

function statusText({ files, behind, uncovered, unmatched }: Awaited<ReturnType<typeof drift>>): string {
  const [are, count] = files.length === 1 ? ["file is", "1 file"] : ["files are", `${files.length} files`];
  const more = (changed: string[]) => (changed.length > 2 ? ` (+${changed.length - 2} more)` : "");
  return [
    behind.length
      ? `${behind.length} of ${files.length} map ${are} behind the code:`
      : `The map is up to date (${count}).`,
    ...behind.map(({ file, changed }) => `- ${file}: ${changed.slice(0, 2).join(", ")}${more(changed)}`),
    ...(uncovered.length ? [`No "covers", so not compared: ${uncovered.join(", ")}`] : []),
    ...unmatched.map(({ file, pattern }) => `${file}: "${pattern}" in "covers" matches no tracked file.`),
  ].join("\n");
}

async function waitHere(until: number) {
  // stdout is the report
  console.error(
    `Waiting for a Claude usage limit, until ${new Date(until).toLocaleString()}. It then continues by itself; Ctrl+C stops it.`,
  );
  while (Date.now() < until) await Bun.sleep(200); // by the clock: a laptop that slept carries on
}

export async function map(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { project: { type: "string" } } });
  const [sub, ...files] = positionals;
  if (sub !== undefined && sub !== "check") throw new Error(USAGE);
  const project = await projectOf(projectFolder(values.project));
  if (!sub) return console.log(statusText(await drift(project, mapOf(project).map)));
  await mapCheck(project, files, {
    limit: waitHere,
    report: (report, shots) => console.log(`${report}\n\nScreenshots: ${shots}`),
  });
}
