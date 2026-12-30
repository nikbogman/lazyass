// `.lazyass/config.toml`: what a project tells lazyass.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { messageOf } from "./errors.ts";
import { type Check, isTable, isText, listOf, maybe, oneOf } from "./guards.ts";
import { home } from "./paths.ts";

/** Where a project has its config. The second is from before the first, and only read without it. */
export const CONFIG_FILES = [".lazyass/config.toml", "lazyass.toml"];

/** For a project in the home folder, `.lazyass/` is where lazyass keeps its own files, with a config.toml of its own. */
function holdsHome(root: string): boolean {
  const dir = join(root, ".lazyass");
  if (!existsSync(dir)) return false;
  const real = realpathSync.native(dir);
  // The usual one too: it stays lazyass's own while LAZYASS_HOME names another.
  const usual = join(homedir(), ".lazyass");
  return real === home() || (existsSync(usual) && real === realpathSync.native(usual));
}
const filesFor = (root: string) => (holdsHome(root) ? CONFIG_FILES.slice(1) : CONFIG_FILES);
export const configFile = (root: string) => filesFor(root).find((file) => existsSync(join(root, file)));

/** Where the feature map is, unless the config says otherwise. */
export const MAP = ".lazyass/map";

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
  /** The lowest level any agent runs at. `start --level` wins over it. */
  level?: Level;
  verify?: VerifyConfig;
};

const EXAMPLE = `check = ["bun test"]
setup = ["bun install"]
copy = [".env"]
offLimits = ["backups/**"]`;

class Wrong extends Error {}
function bad(why: string): never {
  throw new Wrong(why);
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

/** `isOutside`: the map can't be in `.lazyass/`, so it has no usual place. */
function verifyOf(v: unknown, isOutside: boolean): VerifyConfig | undefined {
  if (v === undefined) return;
  const table = checked("verify", v, isTable, "a table");
  checkKeys(table, ["map", "start", "hosts"], "verify.");
  const [map, start] = [
    filled("verify.map", table.map ?? (isOutside ? undefined : MAP)),
    filled("verify.start", table.start),
  ];
  const must = 'an array of host names such as "images.example.com"';
  const hosts = checked("verify.hosts", table.hosts ?? [], listOf(isHost), must);
  const folder = inside(map, `"verify.map"`);
  // The rest of `.lazyass/` is feature state in a worktree, and never committed.
  if (/^\.lazyass(\/|$)/i.test(folder) && (isOutside || folder !== MAP))
    bad(`"verify.map" must be ${isOutside ? "" : `"${MAP}" or `}outside .lazyass`);
  return { map: folder, start, hosts };
}

export function loadConfig(root: string): Config {
  const file = configFile(root);
  if (!file)
    throw new Error(
      `No ${filesFor(root)[0]} in ${root}. Ask Claude to "connect this project to lazyass", or write one. Only "check" is required:\n${EXAMPLE}`,
    );
  try {
    return read(join(root, file), holdsHome(root));
  } catch (e) {
    if (e instanceof Wrong) throw new Error(`${file}: ${e.message}. Example:\n${EXAMPLE}`, { cause: e });
    throw e;
  }
}

function read(file: string, isOutside: boolean): Config {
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
    verify: verifyOf(raw.verify, isOutside),
  };
  if (!config.check.length) bad(`"check" needs at least one command`);
  return config;
}
