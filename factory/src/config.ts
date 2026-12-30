// `lazyass.toml`: what a project tells lazyass.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { messageOf } from "./errors.ts";
import { type Check, isTable, isText, listOf, maybe, oneOf } from "./guards.ts";

/** How capable a model an agent needs. Ordered from weak to strong: `callAgent` relies on it. */
export const LEVELS = ["standard", "strong", "max"] as const;
export type Level = (typeof LEVELS)[number];
export const isLevel = oneOf(LEVELS);

/** How the Verifier checks a change in the app. */
export type VerifyConfig = { map: string; start: string; hosts: string[] };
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
  verify?: VerifyConfig;
};

const EXAMPLE = `check = ["bun test"]
setup = ["bun install"]
copy = [".env"]
offLimits = ["backups/**"]`;

function bad(why: string): never {
  throw new Error(`lazyass.toml: ${why}. Example:\n${EXAMPLE}`);
}

/** `wrong` is told why it is no valid TOML. */
export function readToml(file: string, wrong: (why: string) => never): Record<string, unknown> {
  try {
    const parsed: unknown = Bun.TOML.parse(readFileSync(file, "utf8"));
    return isTable(parsed) ? parsed : {};
  } catch (e) {
    return wrong(`not valid TOML (${messageOf(e)})`);
  }
}

function checkKeys(table: object, known: string[], before = "") {
  for (const key of Object.keys(table)) if (!known.includes(key)) bad(`unknown key "${before}${key}"`);
}

/** The value, if it is what it must be. */
const checked = <T>(key: string, v: unknown, is: Check<T>, must: string): T =>
  is(v) ? v : bad(`"${key}" must be ${must}`);

const isFilled = (v: unknown): v is string => isText(v) && v.trim() !== "";
const filled = (key: string, v: unknown) => checked(key, v, isFilled, "a non-empty string");
const list = (key: string, v: unknown = []) => checked(key, v, listOf(isFilled), "an array of non-empty strings");

/** A path as git writes it. */
function inside(path: string, what: string): string {
  const p = path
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
}

const globs = (key: string, v: unknown) =>
  list(key, v).map((glob) => {
    const p = inside(glob, `"${key}" entry "${glob}"`);
    if (/^!|[{}]/.test(p)) bad(`"${key}" entry "${glob}": "!" and "{}" are not supported`);
    return p;
  });

// They go into a browser flag. A dot and a letter at the end: no "localhost", no IP addresses.
const LABEL = "[a-z0-9]([a-z0-9-]*[a-z0-9])?";
const HOST = new RegExp(`^(${LABEL}\\.)+(?=[a-z0-9-]*[a-z])${LABEL}$`, "i");
const isHost = (v: unknown): v is string => isText(v) && HOST.test(v);

function verifyOf(v: unknown): VerifyConfig | undefined {
  if (v === undefined) return;
  const table = checked("verify", v, isTable, "a table");
  checkKeys(table, ["map", "start", "hosts"], "verify.");
  const [map, start] = [filled("verify.map", table.map), filled("verify.start", table.start)];
  const must = 'an array of host names such as "images.example.com"';
  const hosts = checked("verify.hosts", table.hosts ?? [], listOf(isHost), must);
  return { map: inside(map, `"verify.map"`), start, hosts };
}

export function loadConfig(root: string): Config {
  const file = join(root, "lazyass.toml");
  if (!existsSync(file))
    throw new Error(
      `No lazyass.toml in ${root}. Ask Claude to "connect this project to lazyass", or write one. Only "check" is required:\n${EXAMPLE}`,
    );
  const raw = readToml(file, bad);
  checkKeys(raw, ["setup", "copy", "check", "quickCheck", "preview", "deploy", "offLimits", "level", "verify"]);
  const config = {
    setup: list("setup", raw.setup),
    copy: globs("copy", raw.copy),
    check: list("check", raw.check),
    quickCheck: raw.quickCheck === undefined ? undefined : filled("quickCheck", raw.quickCheck).trim(),
    preview: checked("preview", raw.preview, maybe(isText), "a string"),
    deploy: checked("deploy", raw.deploy, maybe(isText), "a string"),
    offLimits: globs("offLimits", raw.offLimits),
    level: checked("level", raw.level, maybe(isLevel), `one of: ${LEVELS.join(", ")}`),
    verify: verifyOf(raw.verify),
  };
  if (!config.check.length) bad(`"check" needs at least one command`);
  return config;
}
