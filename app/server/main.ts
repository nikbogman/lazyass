// `lazyass app`: the page and the API in one process. `factory/src/commands/app.ts` loads this file and calls `main`.
import { join } from "node:path";
import { parseArgs } from "node:util";

import { apiKey } from "../../factory/src/api/key.ts";
import { serveApi } from "../../factory/src/api/server.ts";
import { hasCode, home, lockFile } from "../../factory/src/state.ts";
import { buildPage } from "./page.ts";

function portFrom(args: string[]): number {
  const { values } = parseArgs({ args, options: { port: { type: "string", default: "8700" } } });
  const port = /^\d{1,5}$/.test(values.port) ? Number(values.port) : Infinity;
  if (port > 65535) throw new Error("--port needs a number up to 65535.");
  return port;
}

/** `BROWSER`, or what the system opens a link with. */
function opener(url: string): string[] {
  if (process.env.BROWSER) return [process.env.BROWSER, url];
  if (process.platform === "win32") return ["rundll32", "url.dll,FileProtocolHandler", url];
  return [process.platform === "darwin" ? "open" : "xdg-open", url];
}

/** The link holds the key, so it is only shown when no browser can be opened. */
async function openBrowser(link: string) {
  const isOpened = await (async () => {
    try {
      // On its own, so that Ctrl+C here doesn't end a browser that this has started.
      const p = Bun.spawn(opener(link), { stdio: ["ignore", "ignore", "ignore"], detached: true, windowsHide: true });
      p.unref();
      // Some openers only end with the browser.
      return (await Promise.race([p.exited, Bun.sleep(5000)])) || 0;
    } catch {
      return 1;
    }
  })();
  if (isOpened !== 0) console.log(`No browser could be opened. Open this link yourself:\n${link}`);
}

/**
 * The server on this port holds a lock in LAZYASS_HOME, which the system drops when it ends. So another start knows
 * that it is this app, without sending the key to a program that only pretends to be.
 */
const lockOf = (port: number) => lockFile(join(home(), `app-${port}.db`), 0);

export async function main(args: string[]) {
  const port = portFrom(args);
  const page = await buildPage();
  let server: ReturnType<typeof serveApi>;
  try {
    server = serveApi({ port, page });
  } catch (e) {
    if (hasCode(e, "EACCES"))
      throw new Error(`This computer doesn't allow port ${port}. Choose another one with: lazyass app --port <n>`, {
        cause: e,
      });
    if (!hasCode(e, "EADDRINUSE")) throw e;
    const free = lockOf(port);
    free?.close();
    if (free)
      throw new Error(`Another program uses port ${port}. Choose one with: lazyass app --port <n>`, { cause: e });
    const url = `http://127.0.0.1:${port}`;
    console.log(`It already runs at ${url}`);
    return openBrowser(`${url}/?key=${apiKey()}`);
  }
  const held = lockOf(Number(new URL(server.url).port));
  process.on("exit", () => held?.close());
  console.log(`${server.url}\nCtrl+C stops it. Threads go on without it.`);
  await openBrowser(`${server.url}/?key=${server.key}`);
}
