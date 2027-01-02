// The secret key of the API. Without it, another user of this computer could start agents as you.
import { timingSafeEqual } from "node:crypto";
import {
  chmodSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { hasCode } from "../errors.ts";
import { home } from "../paths.ts";

/** Leaves a file, or a folder and what gets into it, to the current user alone. Windows ignores file modes, and a folder elsewhere may let others in. */
export function makePrivate(file: string) {
  const isFolder = statSync(file).isDirectory();
  if (process.platform !== "win32") return chmodSync(file, isFolder ? 0o700 : 0o600);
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
  run("icacls.exe", file, "/inheritance:r", "/grant:r", `*${sid}:${isFolder ? "(OI)(CI)" : ""}F`);
}

export const random = () => crypto.getRandomValues(new Uint8Array(32)).toHex();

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
    writeFileSync(made, random());
    // Whole or not at all, and never over the key of another server that starts now.
    linkSync(made, file);
  } catch (e) {
    if (!hasCode(e, "EEXIST")) throw e;
  } finally {
    rmSync(made, { force: true });
  }
  return read(file)!;
}

const TICKET_MS = 10 * 60_000;
const tickets = () => join(home(), "tickets");
/** Named after its hash, so that the name tells nobody the ticket, and after the only server that takes it. */
const ticketFile = (port: number, ticket: string) =>
  join(tickets(), `${port}-${new Bun.CryptoHasher("sha256").update(ticket).digest("hex")}`);

let madePrivate = "";
/** Removes the tickets that are too old, or all those of one server. */
export function dropTickets(ofPort?: number) {
  const isNew = mkdirSync(tickets(), { recursive: true, mode: 0o700 }) !== undefined;
  // Whoever can put a file here can let themselves in. Once is enough, and on Windows it takes a moment.
  if (isNew || madePrivate !== tickets()) makePrivate(tickets());
  madePrivate = tickets();
  for (const name of readdirSync(tickets())) {
    const file = join(tickets(), name);
    const madeAt = statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
    if (Date.now() - madeAt > TICKET_MS || name.startsWith(`${ofPort}-`)) rmSync(file, { force: true });
  }
}

/** Lets one browser in, once, within 10 minutes. The link has this and not the key. */
export function ticketLink(port: number, origin = `http://127.0.0.1:${port}`): string {
  dropTickets();
  const ticket = random();
  writeFileSync(ticketFile(port, ticket), "", { mode: 0o600 });
  return `${origin}/?ticket=${ticket}`;
}

/**
 * A file that leads to a new link, for the program that opens it: other users of this computer may read the arguments
 * of a program, but not this file. It goes with its ticket.
 */
export function ticketPage(port: number): string {
  const link = ticketLink(port);
  const file = `${ticketFile(port, new URL(link).searchParams.get("ticket")!)}.html`;
  const page = `<!doctype html><meta http-equiv="refresh" content="0; url=${link}">`;
  writeFileSync(file, page, { mode: 0o600, flag: "wx" });
  return file;
}

/** Whether this is a ticket. Then it no longer is one. */
export function takeTicket(port: number, given: string | null): boolean {
  if (!given) return false;
  const file = ticketFile(port, given);
  try {
    const { mtimeMs } = statSync(file);
    unlinkSync(file); // fails if another request was first
    rmSync(`${file}.html`, { force: true });
    return Date.now() - mtimeMs <= TICKET_MS;
  } catch (e) {
    if (hasCode(e, "ENOENT")) return false;
    throw e;
  }
}

/** Compares in constant time. */
export function isKey(given: string | undefined | null, key: string): boolean {
  const [a, b] = [Buffer.from(given ?? ""), Buffer.from(key)];
  return a.length === b.length && timingSafeEqual(a, b);
}
