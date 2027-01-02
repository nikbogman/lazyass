// Starting the project's app for a check, and the browser that goes with it.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import type { Mcp } from "../agents/adapter.ts";
import { ROOT } from "../paths.ts";
import { tail } from "../process.ts";
import { type Options, TOOLS } from "./browser-tools.ts";

const START_TIMEOUT = 3 * 60_000;

/** Starts `verify.start` in `cwd`, its output in `file`, and waits for its ready line. */
export async function startApp(
  cwd: string,
  file: string,
  command: string,
  signal?: AbortSignal,
): Promise<{ stop: () => Promise<unknown> } & ({ url: string } | { failure: string })> {
  rmSync(file, { force: true });
  // Detached, so that it outlives us for the moment it needs to stop the app.
  const holder = Bun.spawn([process.execPath, join(ROOT, "src", "app-checks", "keep-app.ts"), file, command], {
    cwd,
    detached: true,
    stdio: ["pipe", "ignore", "ignore"],
    windowsHide: true,
  });
  let exited = false;
  const gone = holder.exited.then(() => (exited = true));
  const stop = () => {
    void holder.stdin.end();
    return gone;
  };
  const end = Date.now() + START_TIMEOUT;
  for (;;) {
    const over = exited; // read before the log, so a last line isn't missed
    const out = existsSync(file) ? readFileSync(file, "utf8") : "";
    const line = /^ready (\S+)[ \t]*\r?\n/m.exec(out)?.[1];
    const url = /^http:\/\/127\.0\.0\.1:\d{1,5}\/?$/.exec(line ?? "")?.[0];
    if (url && URL.canParse(url) && !over) return { stop, url };
    if (signal?.aborted) return { stop, failure: "Stopped." }; // whoever asked for the stop doesn't read this
    const why =
      line && !url
        ? `It printed "ready ${line}": only http://127.0.0.1:<port> is accepted.`
        : over
          ? "It ended before the app was ready."
          : Date.now() > end
            ? `No "ready http://127.0.0.1:<port>" line within ${START_TIMEOUT / 1000}s.`
            : undefined;
    if (why) return { stop, failure: `${why}\n${tail(out.trim())}` };
    await Bun.sleep(100);
  }
}

export const browserMcp = (o: Options): Mcp => ({
  name: "browser",
  command: [process.execPath, join(ROOT, "src", "app-checks", "browser.ts"), JSON.stringify(o)],
  tools: TOOLS.map((t) => t.name),
});

export function removeProfile(profile: string) {
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch {
    // Still held: the next check removes it.
  }
}
