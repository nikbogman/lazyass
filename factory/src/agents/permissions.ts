// What agents may do.
import { type Config, CONFIG_FILES } from "../config.ts";
import { git, zlist } from "../git.ts";
import { denyRules, offLimits } from "../patterns.ts";
import type { State } from "../state.ts";
import type { Permissions } from "./adapter.ts";
import { AGENTS } from "./roles.ts";

/** Windows opens a file by its name in any case. The config is named the same in every project, so it can say so. */
const inAnyCase = (path: string) => path.replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`);
const secretRules = (s: Pick<State, "config">) => denyRules([...offLimits(s), ...CONFIG_FILES.map(inAnyCase)]);
const NEVER = ["Bash(git push:*)"];

/** For an agent that reads the project and writes one file in `.lazyass/`. */
export const filePermissions = (s: State, file: string, deny: string[]): Permissions => ({
  tools: ["Read", "Edit", "Write", "Glob", "Grep"],
  allow: ["Read(./**)", `Edit(./.lazyass/${file})`],
  deny: [...NEVER, ...secretRules(s), ...deny],
});

// Tested against the real CLI, 2026-12-27. `Read(./**)` also covers Glob and Grep; allowing those by
// name lets them search outside the worktree. `git commit` must start with -m, because
// `git commit -F ../.env` would put a secret in a commit message. `git diff` takes no paths for the same reason.
const BUILDER_GIT = [
  "git status:*",
  "git log:*",
  "git diff",
  "git diff HEAD",
  "git diff --cached",
  "git add:*",
  "git commit -m:*",
];

/** What a Builder must not change in `.lazyass/`: what the other agents hand back, and the script's own files. */
const NOT_THE_BUILDERS = [...Object.values(AGENTS).map((a) => a.file), ".gitignore", "request.md", "diff.patch"];

/**
 * The quick check takes paths the Builder chooses, so its arguments are refused for off-limits and copied files and
 * for paths outside the worktree. In these rules `*` matches any text, spaces and "/" included, and deny wins over
 * allow. They only see the command's text: a folder that holds such a file gets through.
 */
function quickCheckDenies(s: State): string[] {
  const command = s.config.quickCheck;
  if (!command) return [];
  // One short rule per pattern, because the Windows command line has a length limit. It refuses a bit too much, such
  // as `src/backups.ts` for `backups/**`, to err on the safe side. A "\" in place of a "/" is caught too.
  const files = offLimits(s).map((p) => {
    const text = p.replace(/(?:\[[^\]]*\]|[*?/()])+/g, "*").replace(/^\*|\*$/g, "");
    return text ? `*${text}*` : "*";
  });
  // Up and out, home and variables, and absolute paths, the last two for `C:/x` and `C:\x`. None may end in ":*",
  // which would make the rule a prefix.
  const outside = ["*..*", "*~*", "*$*", "/*", "* /*", '*"/*', "*'/*", "*=/*", "*:/*", "*:**"];
  return [...files, ...outside].map((args) => `Bash(${command} ${args})`);
}

export const builderPermissions = (s: State): Permissions => ({
  tools: ["Read", "Edit", "Write", "Glob", "Grep", "Bash"],
  allow: [
    "Read(./**)",
    "Edit(./**)",
    ...BUILDER_GIT.map((c) => `Bash(${c})`),
    ...s.config.check.map((c) => `Bash(${c})`),
    ...(s.config.quickCheck ? [`Bash(${s.config.quickCheck}:*)`] : []),
  ],
  deny: [
    ...NEVER,
    // --output writes and --pathspec-from-file reads outside the worktree. git takes shortened option names too.
    "Bash(git *--ou*)",
    "Bash(git *--pa*)",
    "Edit(./.git)",
    "Edit(./.git/**)",
    ...NOT_THE_BUILDERS.map((f) => `Edit(./.lazyass/${f})`),
    ...secretRules(s),
    ...quickCheckDenies(s),
  ],
});

/** The user's working copy holds what a worktree doesn't: every git-ignored file, `.env` and the like. None is read. */
export async function mapperPermissions(project: string, config: Config): Promise<Permissions> {
  // ponytail: one rule per ignored file or folder, on the command line. Very many would pass Windows' 32k limit.
  const ignored = zlist(await git(project, ["ls-files", "-z", "-o", "-i", "--exclude-standard", "--directory"]));
  return {
    tools: ["Read", "Glob", "Grep"],
    allow: ["Read(./**)"],
    deny: [
      ...NEVER,
      ...secretRules({ config }),
      ...ignored.map((p) => p.replace(/\/$/, "")).flatMap((p) => [`Read(./${p})`, `Read(./${p}/**)`]),
    ],
  };
}
