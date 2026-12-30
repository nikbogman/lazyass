// Reading the lazyass.toml of a project, with a refusal that says what is wrong with it.
import { ActionError, messageOf } from "../errors.ts";
import { loadConfig } from "../git.ts";
import type { Config } from "../state.ts";

const KEY = "setup|copy|check|quickCheck|preview|deploy|offLimits|level|verify(?:\\.(?:map|start|hosts))?";

/** What `loadConfig` says may quote the file. Each of its messages is known here by how it starts, like in api/reason.ts. */
const KNOWN: [RegExp, string][] = [
  [/^No lazyass\.toml in /, 'The project has no lazyass.toml. Ask Claude to "connect this project to lazyass".'],
  [/^lazyass\.toml: not valid TOML/, "lazyass.toml is not valid TOML. Correct it in the project."],
  [/^lazyass\.toml: unknown key /, "lazyass.toml has a key that lazyass doesn't know. Correct it in the project."],
  [
    /^lazyass\.toml: "(copy|offLimits)" entry /,
    'lazyass.toml: "$1" must list paths inside the project, without "!" and "{}".',
  ],
  // After such a key come only words of lazyass itself.
  [new RegExp(`^lazyass\\.toml: ("(?:${KEY})" (?:must be|needs) [^\\n]*)\\. Example:`), "lazyass.toml: $1."],
];

function problemOf(message: string): string {
  for (const [start, sentence] of KNOWN) {
    const found = start.exec(message);
    if (found) return found[0].replace(start, sentence);
  }
  return "lazyass.toml can't be used. Correct it in the project.";
}

export function configOf(project: string): Config {
  try {
    return loadConfig(project);
  } catch (e) {
    const full = messageOf(e);
    throw new ActionError("project_problem", problemOf(full), { full, cause: e });
  }
}
