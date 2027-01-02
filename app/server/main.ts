// `lazyass app`: the page and the API in one process. `factory/src/commands/app.ts` loads this file and calls `main`.
import { isIP } from "node:net";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { dropTickets, ticketLink, ticketPage } from "../../factory/src/api/key.ts";
import { serveApi } from "../../factory/src/api/server.ts";
import { hasCode } from "../../factory/src/errors.ts";
import { lockFile } from "../../factory/src/lock.ts";
import { home } from "../../factory/src/paths.ts";
import { buildPage } from "./page.ts";

function optionsFrom(args: string[]) {
  const { values } = parseArgs({
    args,
    options: { port: { type: "string", default: "8700" }, public: { type: "string" }, listen: { type: "string" } },
  });
  const port = /^\d{1,5}$/.test(values.port) ? Number(values.port) : Infinity;
  if (port > 65535) throw new Error("--port needs a number up to 65535.");
  const publicUrl = values.public === undefined ? undefined : originOf(values.public);
  if (values.listen !== undefined && !isIP(values.listen))
    throw new Error("--listen needs an IP address of this computer, such as 0.0.0.0 for all of them.");
  if (values.listen !== undefined && !publicUrl)
    throw new Error("--listen only works with --public, the address where browsers open the page.");
  return { port, publicUrl, listen: values.listen };
}

/** Only https: the link and the cookie that let a browser in would be readable on the way. */
function originOf(given: string): string {
  const url = URL.parse(given);
  if (url?.protocol !== "https:" || url.href !== `${url.origin}/`)
    throw new Error("--public needs an https address without a path, such as https://lazyass.example.com.");
  return url.origin;
}

/** `BROWSER`, or what the system opens a link or a file with. */
function opener(what: string): string[] {
  if (process.env.BROWSER) return [process.env.BROWSER, what];
  if (process.platform === "win32") return ["rundll32", "url.dll,FileProtocolHandler", what];
  return [process.platform === "darwin" ? "open" : "xdg-open", what];
}

async function openBrowser(port: number, publicUrl?: string) {
  // Whoever uses it is on another device.
  if (publicUrl)
    return console.log(
      `Open this link in your browser. It works once, within 10 minutes:\n${ticketLink(port, publicUrl)}`,
    );
  // Whoever opens a link first is let in, and only Windows hides the arguments of a program from other users.
  const isHidden = process.platform === "win32";
  const what = isHidden ? ticketLink(port) : ticketPage(port);
  const isOpened = await (async () => {
    try {
      // On its own, so that Ctrl+C here doesn't end a browser that this has started.
      const p = Bun.spawn(opener(what), { stdio: ["ignore", "ignore", "ignore"], detached: true, windowsHide: true });
      p.unref();
      // Some openers only end with the browser.
      return (await Promise.race([p.exited, Bun.sleep(5000)])) || 0;
    } catch {
      return 1;
    }
  })();
  const [works, link] = ["It works once, within 10 minutes:", () => ticketLink(port)];
  if (isOpened !== 0) console.log(`No browser could be opened. Open this link yourself. ${works}\n${link()}`);
  // Some browsers may not read files in a hidden folder, and nothing tells.
  else if (!isHidden) console.log(`If no page opens, open this link yourself. ${works}\n${link()}`);
}

/**
 * The server on this port holds a lock in LAZYASS_HOME, which the system drops when it ends. So another start knows
 * that it is this app, without sending the key to a program that only pretends to be.
 */
const lockOf = (port: number) => lockFile(join(home(), `app-${port}.db`), 0);

export async function main(args: string[]) {
  const { port, publicUrl, listen } = optionsFrom(args);
  const page = await buildPage();
  let server: ReturnType<typeof serveApi>;
  try {
    server = serveApi({ port, page, publicUrl, listen });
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
    console.log(`It already runs at http://127.0.0.1:${port}`);
    return openBrowser(port, publicUrl);
  }
  const own = Number(new URL(server.url).port);
  const held = lockOf(own);
  dropTickets(own); // of one that was killed
  setInterval(dropTickets, 60_000);
  process.on("exit", () => {
    dropTickets(own);
    held?.close();
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit());
  console.log(`${server.url}\nCtrl+C stops it. Threads go on without it.`);
  await openBrowser(own, publicUrl);
}
