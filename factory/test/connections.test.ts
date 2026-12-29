// What Settings and Details ask the API for. `gh` is the stub, and `claude` one that this file makes.
import { afterAll, afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, cpSync, rmSync } from "node:fs";
import { delimiter, join } from "node:path";

import type { Projects } from "../src/api/types.ts";
import { killTree } from "../src/process.ts";
import { cleanup, CONFIG, REPO, sh, world, write } from "./helpers.ts";

setDefaultTimeout(120_000);

type World = ReturnType<typeof world>;
const servers: Bun.Subprocess[] = [];
afterEach(async () => {
  for (const p of servers.splice(0)) {
    await killTree(p.pid);
    await p.exited;
  }
});
afterAll(cleanup);

async function serve(w: World, env: Record<string, string> = {}) {
  const clone = join(w.root, "lazyass", "factory");
  for (const part of ["package.json", "src", "agents", "recipes"])
    cpSync(join(REPO, "factory", part), join(clone, part), { recursive: true });
  const code = `import { serveApi } from ${JSON.stringify(join(clone, "src", "api", "server.ts"))};
const { url, key } = serveApi({ port: 0 });
console.log(JSON.stringify({ url, key }));`;
  const p = Bun.spawn([process.execPath, "-e", code], {
    cwd: w.root,
    env: { ...w.env, ...env },
    stdin: "ignore",
    stdout: "pipe",
    windowsHide: true,
  });
  servers.push(p);
  const first = await p.stdout.getReader().read();
  const { url, key } = JSON.parse(new TextDecoder().decode(first.value)) as { url: string; key: string };
  return async (path: string) => (await fetch(url + path, { headers: { Authorization: `Bearer ${key}` } })).text();
}

test("says whether GitHub and Claude can be used, and nothing about whose login it is", async () => {
  const w = world();
  const bin = join(w.root, "bin");
  // It prints what the file says, and only for the one question that costs nothing.
  write(bin, {
    "claude.ts": `if (process.argv.slice(2).join(" ") !== "auth status --json") process.exit(9);
console.log(await Bun.file(${JSON.stringify(join(w.scenario, "claude"))}).text());`,
  });
  const script = join(bin, "claude.ts");
  if (process.platform === "win32") write(bin, { "claude.cmd": `@"${process.execPath}" "${script}" %*\r\n` });
  else write(bin, { claude: `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n` });
  if (process.platform !== "win32") chmodSync(join(bin, "claude"), 0o755);
  const get = await serve(w, { LAZYASS_ADAPTER: "claude", PATH: bin + delimiter + w.env.PATH });
  const said = async (claude: string) => {
    write(w.scenario, { claude });
    return get("/v1/connections");
  };

  expect(await said('{"loggedIn": true, "email": "me@example.invalid"}')).toBe('{"github":true,"claude":true}');
  write(w.scenario, { "gh-auth": "The token of me@example.invalid is invalid." });
  expect(await said('{"loggedIn": false}')).toBe('{"github":false,"claude":false}');
  // No connection says nothing about the login.
  write(w.scenario, { "gh-auth-error": "dial tcp: no such host" });
  expect(await said("me@example.invalid: something else")).toBe("{}");
  expect(w.gh()).toEqual([]);
});

test("a project tells which screens can be checked, and how many of them changed", async () => {
  const map = "---\ncovers: ui/list.tsx\n---\nThe list.\n";
  const w = world({
    config: { ...CONFIG, verify: { map: "docs/features", start: "bun dev" } },
    files: {
      "docs/features/README.md": "Sign in as test.\n",
      "docs/features/list.md": map,
      "docs/features/film.md": map.replace("list", "film"),
      "ui/list.tsx": "a",
      "ui/film.tsx": "a",
    },
  });
  const get = await serve(w);
  const screens = async () => (JSON.parse(await get("/v1/projects")) as Projects).projects[0]?.screens;
  expect(await screens()).toEqual({ all: 2, changed: 0 });
  write(w.project, { "ui/list.tsx": "b" });
  sh(w.project, "git", "commit", "-qam", "change");
  expect(await screens()).toEqual({ all: 2, changed: 1 });
  rmSync(join(w.project, "docs"), { recursive: true });
  expect(await screens()).toBeUndefined();
});
