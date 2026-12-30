// `lazyass start`.
import { parseArgs } from "node:util";

import { start as startFeature } from "../actions/start.ts";
import { LEVELS } from "../config.ts";
import { RECIPES } from "../state.ts";
import { projectFolder, queuedText, USAGE, userWords } from "./shared.ts";

export async function start(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      name: { type: "string" },
      project: { type: "string" },
      context: { type: "string" },
      recipe: { type: "string" },
      level: { type: "string" },
      from: { type: "string" },
    },
  });
  const recipe = RECIPES.find((r) => r === values.recipe);
  if (values.recipe !== undefined && !recipe) throw new Error(`No recipe "${values.recipe}": ${RECIPES.join(", ")}.`);
  const level = LEVELS.find((l) => l === values.level);
  if (values.level !== undefined && !level) throw new Error(`No level "${values.level}": ${LEVELS.join(", ")}.`);
  const request = await userWords(positionals);
  if (!request) throw new Error(`What should be done?\n${USAGE}`);
  const { kind, name, project } = await startFeature({
    project: projectFolder(values.project),
    request,
    name: values.name,
    context: values.context,
    recipe,
    level,
    from: values.from,
  });
  console.log(
    kind === "started" ? `[${name}] started in ${project}` : `[${name}] queued in ${project}: ${queuedText()}`,
  );
}
