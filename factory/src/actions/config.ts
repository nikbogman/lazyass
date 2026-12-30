// Reading the config of a project, with a refusal that says what is wrong with it.
import { type Config, loadConfig } from "../config.ts";
import { ActionError, messageOf } from "../errors.ts";

const KEY = "setup|copy|check|quickCheck|preview|deploy|offLimits|level|verify(?:\\.(?:map|start|hosts))?";

/** What `loadConfig` says may quote the file. Each of its messages is known here by how it starts, like in reason.ts. */
const FILE = "((?:\\.lazyass/config|lazyass)\\.toml)";
const KNOWN: [RegExp, string][] = [
  [
    /^No \.lazyass\/config\.toml in /,
    'The project has no lazyass config. Ask Claude to "connect this project to lazyass".',
  ],
  [new RegExp(`^${FILE}: not valid TOML`), "$1 is not valid TOML. Correct it in the project."],
  [new RegExp(`^${FILE}: unknown key `), "$1 has a key that lazyass doesn't know. Correct it in the project."],
  [
    new RegExp(`^${FILE}: "(copy|offLimits)" entry `),
    '$1: "$2" must list paths inside the project, without "!" and "{}".',
  ],
  // After such a key come only words of lazyass itself.
  [new RegExp(`^${FILE}: ("(?:${KEY})" (?:must be|needs) [^\\n]*)\\. Example:`), "$1: $2."],
];

function problemOf(message: string): string {
  for (const [start, sentence] of KNOWN) {
    const found = start.exec(message);
    if (found) return found[0].replace(start, sentence);
  }
  return "The project's lazyass config can't be used. Correct it in the project.";
}

export function configOf(project: string): Config {
  try {
    return loadConfig(project);
  } catch (e) {
    const full = messageOf(e);
    throw new ActionError("project_problem", problemOf(full), { full, cause: e });
  }
}
