// Running other programs, and stopping them.
import { closeSync, mkdtempSync, openSync, readFileSync, readSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Also a process group, with a minus in front. */
export function kill(pid: number) {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // already gone
  }
}

export async function killTree(pid: number) {
  if (process.platform === "win32") {
    await Bun.spawn(["taskkill", "/PID", String(pid), "/T", "/F"], {
      stdio: ["ignore", "ignore", "ignore"],
      windowsHide: true,
    }).exited;
    return;
  }
  // ponytail: processes that already detached from their parent are missed; use cgroups if that matters.
  const ps = Bun.spawnSync(["ps", "-A", "-o", "pid=,ppid="]).stdout.toString();
  const pairs = ps
    .trim()
    .split("\n")
    .map((l) => l.trim().split(/\s+/).map(Number));
  const tree = [pid];
  for (let i = 0; i < tree.length; i++) tree.push(...pairs.filter((p) => p[1] === tree[i]).map((p) => p[0]!));
  tree.forEach(kill);
}

const children = new Set<number>();
/** Stops what `exec` is running now. */
export const killChildren = () => Promise.all([...children].map(killTree));

type Result = { code: number; out: string; err: string };

/** What Bun.spawn needs to run a shell command line. */
export const shell = (line: string) =>
  process.platform === "win32"
    ? // cmd takes off the outer quotes and reads the rest as typed, so Bun must not quote it again.
      { cmd: [process.env.comspec || "cmd.exe", "/d", "/s", "/c", `"${line}"`], windowsVerbatimArguments: true }
    : { cmd: ["/bin/sh", "-c", line] };

/** Gives each whole line of a file as it is written. Returns what stops that. */
function follow(file: string, onLine: (line: string) => void): () => void {
  const fd = openSync(file, "r");
  const chunk = Buffer.alloc(64 * 1024);
  let read = 0;
  let rest = Buffer.alloc(0);
  const timer = setInterval(() => {
    for (let n; (n = readSync(fd, chunk, 0, chunk.length, read)); read += n) {
      rest = Buffer.concat([rest, chunk.subarray(0, n)]);
      // Cut at the byte of a line break, so no character is split.
      for (let at; (at = rest.indexOf(10)) >= 0; rest = rest.subarray(at + 1)) onLine(rest.toString("utf8", 0, at));
    }
  }, 200);
  return () => (clearInterval(timer), closeSync(fd));
}

/** Runs a program (array) or a shell command line (string). Output goes through files, so a stray child can't hang us. */
export async function exec(
  cmd: string[] | string,
  o: {
    cwd: string;
    input?: string;
    timeoutMs: number;
    /** Ends the program and all it started. */
    signal?: AbortSignal;
    env?: Record<string, string | undefined>;
    /** Told of the lines of its output while it runs. The last ones may come only with the result. */
    onLine?: (line: string) => void;
  },
): Promise<Result> {
  const tmp = mkdtempSync(join(tmpdir(), "lazyass-"));
  const [outFile, errFile] = [join(tmp, "out"), join(tmp, "err")];
  const [out, err] = [openSync(outFile, "w"), openSync(errFile, "w")];
  const env = o.env ?? process.env;
  let timedOut = false;
  let unfollow: (() => void) | undefined;
  let stopped: Promise<unknown> | undefined;
  try {
    const { pid, exited } = Bun.spawn({
      ...(typeof cmd === "string" ? shell(cmd) : { cmd }),
      cwd: o.cwd,
      env,
      stdin: o.input === undefined ? "ignore" : new TextEncoder().encode(o.input),
      stdout: out,
      stderr: err,
      windowsHide: true,
    });
    children.add(pid);
    if (o.onLine) unfollow = follow(outFile, o.onLine);
    const timer = setTimeout(() => ((timedOut = true), void killTree(pid)), o.timeoutMs);
    const stop = () => void (stopped = killTree(pid));
    if (o.signal?.aborted) stop();
    else o.signal?.addEventListener("abort", stop);
    const code = await exited.finally(() => (clearTimeout(timer), children.delete(pid)));
    o.signal?.removeEventListener("abort", stop);
    await stopped; // what it started may still hold files for a moment
    const errText = readFileSync(errFile, "utf8") + (timedOut ? `\ntimed out after ${o.timeoutMs / 1000}s` : "");
    return { code: timedOut ? 124 : code, out: readFileSync(outFile, "utf8"), err: errText };
  } finally {
    unfollow?.();
    closeSync(out);
    closeSync(err);
    try {
      rmSync(tmp, { recursive: true, force: true });
    } catch {
      // a leftover child may still hold the files
    }
  }
}

/** The end of what a program or an agent said. */
export const tail = (t: string, n = 6000) => (t.length > n ? "[...]\n" + t.slice(-n) : t);
