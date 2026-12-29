// Makes the page: its files, ready to be served. Nothing is written to disk.
import { basename, join } from "node:path";

/** Answers what is not the API. Every address without a file of its own gets the page, which knows its screens. */
export async function buildPage(): Promise<(request: Request) => Response> {
  const source = join(import.meta.dir, "..", "page");
  const built = await Bun.build({
    entrypoints: [join(source, "index.html")],
    target: "browser",
    minify: true,
    publicPath: "/",
    external: ["/font/*"], // else they end up in the CSS, which the server's rules for the browser don't allow
    define: { "process.env.NODE_ENV": '"production"' },
    naming: { chunk: "[name]-[hash].[ext]", asset: "[name]-[hash].[ext]" },
  });
  const files = new Map<string, Blob>(built.outputs.map((file) => [`/${basename(file.path)}`, file]));
  for (const font of new Bun.Glob("*.woff2").scanSync(join(source, "font")))
    files.set(`/font/${font}`, Bun.file(join(source, "font", font)));
  const page = files.get("/index.html");
  if (!page) throw new Error("The page could not be built.");

  return (request) => {
    if (request.method !== "GET") return new Response("Only GET works here.", { status: 405 });
    const { pathname } = new URL(request.url);
    const file = files.get(pathname);
    if (file && file !== page) {
      // Its name changes with what is in it. A font stays as it is.
      const headers = { "Content-Type": file.type, "Cache-Control": "private, max-age=31536000, immutable" };
      return new Response(file, { headers });
    }
    if (/\.\w+$/.test(pathname)) return new Response("There is nothing at this address.", { status: 404 });
    return new Response(page, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  };
}
