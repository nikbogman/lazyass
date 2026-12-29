// The secret key of the API. Without it, another user of this computer could start agents as you.
import { timingSafeEqual } from "node:crypto";
import { chmodSync, linkSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { hasCode, home } from "../state.ts";

/** Leaves a file to the current user alone. Windows ignores file modes, and a folder elsewhere may let others in. */
export function makePrivate(file: string) {
  if (process.platform !== "win32") return chmodSync(file, 0o600);
  const run = (tool: string, ...args: string[]) => {
    // By its full path: Git Bash has another `whoami`.
    const path = join(process.env.SystemRoot || "C:\\Windows", "System32", tool);
    const r = Bun.spawnSync([path, ...args], { windowsHide: true });
    if (r.exitCode !== 0) throw new Error(`${tool} could not make ${file} private: ${r.stderr.toString().trim()}`);
    return r.stdout.toString();
  };
  const sid = /S-1-[\d-]+/.exec(run("whoami.exe", "/user", "/fo", "csv", "/nh"))?.[0];
  if (!sid) throw new Error(`Could not make ${file} private: whoami gave no user id.`);
  // A new file may have entries of its own, from the default of an administrator's login, and the second call leaves
  // those of others in place. After a reset there are only inherited ones, which it removes.
  run("icacls.exe", file, "/reset");
  run("icacls.exe", file, "/inheritance:r", "/grant:r", `*${sid}:F`);
}

function read(file: string): string | undefined {
  let key: string;
  try {
    key = readFileSync(file, "utf8").trim();
  } catch (e) {
    if (hasCode(e, "ENOENT")) return undefined;
    throw e;
  }
  if (!/^[0-9a-f]{64}$/.test(key)) throw new Error(`${file} is damaged. Delete it, and a new key is made.`);
  return key;
}

/** The key of this LAZYASS_HOME: 32 random bytes, made the first time. */
export function apiKey(): string {
  const file = join(home(), "key");
  const there = read(file);
  if (there) return there;
  const made = `${file}.${process.pid}.tmp`;
  rmSync(made, { force: true });
  try {
    writeFileSync(made, "", { mode: 0o600 });
    makePrivate(made); // before the key is in it
    writeFileSync(made, crypto.getRandomValues(new Uint8Array(32)).toHex());
    // Whole or not at all, and never over the key of another server that starts now.
    linkSync(made, file);
  } catch (e) {
    if (!hasCode(e, "EEXIST")) throw e;
  } finally {
    rmSync(made, { force: true });
  }
  return read(file)!;
}

/** Compares in constant time. */
export function isKey(given: string | undefined | null, key: string): boolean {
  const [a, b] = [Buffer.from(given ?? ""), Buffer.from(key)];
  return a.length === b.length && timingSafeEqual(a, b);
}
