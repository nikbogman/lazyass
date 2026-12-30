// `lazyass.toml`: what a project tells lazyass.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { messageOf } from "./errors.ts";
import { isTable, oneOf } from "./guards.ts";

/** How capable a model an agent needs. Ordered from weak to strong: `callAgent` relies on it. */
export const LEVELS = ["standard", "strong", "max"] as const;
export type Level = (typeof LEVELS)[number];
export const isLevel = oneOf(LEVELS);

/** `lazyass.toml`. */
export type Config = {
  setup: string[];
  copy: string[];
  check: string[];
  /** A fast command that the Builder may run with file paths added. lazyass never runs it. */
  quickCheck?: string;
  preview?: string;
  deploy?: string;
  offLimits: string[];
  /** The lowest level any agent runs at. `start --level` wins over `lazyass.toml`. */
  level?: Level;
  /** How the Verifier checks a change in the app. */
  verify?: { map: string; start: string; hosts: string[] };
};

const EXAMPLE = `check = ["bun test"]
setup = ["bun install"]
copy = [".env"]
offLimits = ["backups/**"]`;

export function loadConfig(root: string): Config {
  const file = join(root, "lazyass.toml");
  if (!existsSync(file))
    throw new Error(
      `No lazyass.toml in ${root}. Ask Claude to "connect this project to lazyass", or write one. Only "check" is required:\n${EXAMPLE}`,
    );
  const bad = (why: string): never => {
    throw new Error(`lazyass.toml: ${why}. Example:\n${EXAMPLE}`);
  };
  const parse = (): unknown => {
    try {
      return Bun.TOML.parse(readFileSync(file, "utf8"));
    } catch (e) {
      return bad(`not valid TOML (${messageOf(e)})`);
    }
  };
  const isTexts = (v: unknown): v is string[] =>
    Array.isArray(v) && v.every((x) => typeof x === "string" && x.trim() !== "");
  const parsed = parse();
  const raw = isTable(parsed) ? parsed : {};
  const known = ["setup", "copy", "check", "quickCheck", "preview", "deploy", "offLimits", "level", "verify"];
  for (const key of Object.keys(raw)) if (!known.includes(key)) bad(`unknown key "${key}"`);
  const list = (key: string): string[] => {
    const v = raw[key] ?? [];
    return isTexts(v) ? v : bad(`"${key}" must be an array of non-empty strings`);
  };
  const text = (key: string): string | undefined => {
    const v = raw[key];
    return v === undefined || typeof v === "string" ? v : bad(`"${key}" must be a string`);
  };
  const quickCheck = (v: unknown): string | undefined => {
    if (v === undefined) return;
    return typeof v === "string" && v.trim() ? v.trim() : bad(`"quickCheck" must be a non-empty string`);
  };
  const level = (v: unknown): Config["level"] =>
    v === undefined || isLevel(v) ? v : bad(`"level" must be one of: ${LEVELS.join(", ")}`);
  const inside = (g: string, what: string) => {
    const p = g
      .replaceAll("\\", "/")
      .replace(/^(\.\/)+/, "")
      .replace(/\/+$/, "");
    if (
      /^(\/|~|[a-z]:)/i.test(p) ||
      p.split("/").some((part) => part === ".." || part.toLowerCase() === ".git") ||
      !p ||
      p === "."
    )
      bad(`${what} must be a path inside the project`);
    return p;
  };
  const globs = (key: string) =>
    list(key).map((g) => {
      const p = inside(g, `"${key}" entry "${g}"`);
      if (/^!|[{}]/.test(p)) bad(`"${key}" entry "${g}": "!" and "{}" are not supported`);
      return p;
    });
  const verify = (v: unknown): Config["verify"] => {
    if (v === undefined) return;
    if (!isTable(v)) return bad(`"verify" must be a table`);
    for (const key of Object.keys(v)) if (!["map", "start", "hosts"].includes(key)) bad(`unknown key "verify.${key}"`);
    const needed = (key: string): string => {
      const value = v[key];
      return typeof value === "string" && value.trim() ? value : bad(`"verify.${key}" must be a non-empty string`);
    };
    const [map, start, hosts] = [needed("map"), needed("start"), v.hosts ?? []];
    // They go into a browser flag. A dot and a letter at the end: no "localhost", no IP addresses.
    const label = "[a-z0-9]([a-z0-9-]*[a-z0-9])?";
    const host = new RegExp(`^(${label}\\.)+(?=[a-z0-9-]*[a-z])${label}$`, "i");
    if (!isTexts(hosts) || hosts.some((h) => !host.test(h)))
      return bad(`"verify.hosts" must be an array of host names such as "images.example.com"`);
    return { map: inside(map, `"verify.map"`), start, hosts };
  };
  const config = {
    setup: list("setup"),
    copy: globs("copy"),
    check: list("check"),
    quickCheck: quickCheck(raw.quickCheck),
    preview: text("preview"),
    deploy: text("deploy"),
    offLimits: globs("offLimits"),
    level: level(raw.level),
    verify: verify(raw.verify),
  };
  if (!config.check.length) bad(`"check" needs at least one command`);
  return config;
}
