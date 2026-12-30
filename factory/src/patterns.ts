// The paths that a project or a plan names, and what may not be read or changed.
import { CONFIG_FILES } from "./config.ts";
import type { State } from "./state.ts";

/** What agents may not read or change. */
export const offLimits = (s: Pick<State, "config">) => [...CONFIG_FILES, ...s.config.offLimits, ...s.config.copy];

/** A pattern without "/" matches at any depth; a matched folder covers everything in it. */
export function matches(path: string, pattern: string): boolean {
  const glob = new Bun.Glob(pattern.toLowerCase());
  const parts = path.toLowerCase().split("/");
  return pattern.includes("/")
    ? parts.some((_, i) => glob.match(parts.slice(0, i + 1).join("/")))
    : parts.some((part) => glob.match(part));
}

/**
 * Whether a path a plan lists covers a file: one ending in "/" covers what is below it, one with "*" is a pattern,
 * and any other is that very file, unlike in `matches`, where "README.md" is one at any depth.
 */
export const covers = (entry: string, path: string) =>
  entry === path || (entry.endsWith("/") && path.startsWith(entry)) || (entry.includes("*") && matches(path, entry));

/** The same meaning as `matches`, written as permission rules for an agent. */
export const denyRules = (patterns: string[]) =>
  patterns
    .flatMap((p) => (p.includes("/") ? [p, `${p}/**`] : [p, `${p}/**`, `**/${p}`, `**/${p}/**`]))
    .flatMap((p) => [`Read(./${p})`, `Edit(./${p})`]);
