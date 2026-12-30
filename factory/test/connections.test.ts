// What Settings and Details ask the API for. `gh` is the stub, and `claude` one that this file makes.
import { afterAll, afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, cpSync, renameSync, rmSync } from "node:fs";
import { delimiter, join } from "node:path";

import type { Projects } from "../src/api/types.ts";
import { loadConfig } from "../src/config.ts";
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
    const both = await Promise.all(["github", "claude"].map((of) => get(`/v1/connections/${of}`)));
    return both.map((one) => JSON.parse(one));
  };

  expect(await said('{"loggedIn": true, "email": "me@example.invalid"}')).toEqual([
    { is: "connected" },
    { is: "connected" },
  ]);
  write(w.scenario, { "gh-auth": "The token of me@example.invalid is invalid." });
  expect(await said('{"loggedIn": false}')).toEqual([{ is: "logged_out" }, { is: "logged_out" }]);
  // No connection says nothing about the login.
  write(w.scenario, { "gh-auth-error": "dial tcp: no such host" });
  expect(await said("me@example.invalid: something else")).toEqual([{}, {}]);
  expect(w.gh()).toEqual([]);

  // Neither program is there. The PATH has nothing of this computer.
  const without = await serve(w, { LAZYASS_ADAPTER: "claude", PATH: join(w.root, "empty") });
  expect(await without("/v1/connections/github")).toBe('{"is":"not_installed"}');
  expect(await without("/v1/connections/claude")).toBe('{"is":"not_installed"}');
  expect(await without("/v1/connections/other")).toContain("not_found");
});

test("a gh that hangs keeps no answer about Claude waiting", async () => {
  const w = world();
  const bin = join(w.root, "slow");
  if (process.platform === "win32")
    write(bin, { "gh.cmd": `@"${process.execPath}" -e "setTimeout(() => {}, 60000)"\r\n` });
  else write(bin, { gh: "#!/bin/sh\nexec sleep 60\n" });
  if (process.platform !== "win32") chmodSync(join(bin, "gh"), 0o755);
  const get = await serve(w, { PATH: bin + delimiter + w.env.PATH });
  const github = get("/v1/connections/github").catch(() => "stopped");
  const first = await Promise.race([github, get("/v1/connections/claude")]);
  expect(first).toBe('{"is":"connected"}');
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

  // Counted again only after a commit or a change of the map.
  const { mapSize } = await import("../src/app-checks/map.ts");
  const config = loadConfig(w.project);
  const first = await mapSize(w.project, config);
  expect(await mapSize(w.project, config)).toBe(first);
  write(w.project, { "docs/features/film.md": map.replace("ui/list.tsx", "../outside.tsx, ui/film.tsx") });
  expect(await screens()).toEqual({ all: 2, changed: 1 });
  write(w.project, { "docs/features/list.md": `${map}More.\n` }); // being brought up to date
  expect(await screens()).toEqual({ all: 2, changed: 0 });

  // Not "no screens" when git can't tell.
  renameSync(join(w.project, ".git", "HEAD"), join(w.project, ".git", "gone"));
  write(w.project, { ".git/HEAD": "ref: refs/heads/none\n" });
  expect(await screens()).toBe("unreadable");
  rmSync(join(w.project, "docs"), { recursive: true });
  expect(await screens()).toBeUndefined();
});

test("a GitHub login that works is not asked about again in the next minute, and a repaired one shows at once", async () => {
  const w = world();
  const get = await serve(w);
  const problem = async () => (JSON.parse(await get("/v1/projects")) as Projects).projects[0]!.problem;
  write(w.scenario, { "gh-auth": "The token is invalid." });
  expect(await problem()).toContain("gh can't use GitHub.");
  rmSync(join(w.scenario, "gh-auth"));
  expect(await problem()).toBeUndefined();
  write(w.scenario, { "gh-auth": "The token is invalid." });
  expect(await problem()).toBeUndefined();
  // A start always asks.
  expect((await w.cli(["start", "add the feature"])).err).toContain("gh can't use GitHub");
});
