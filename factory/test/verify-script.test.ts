// `app/scripts/verify.ts`: what must hold when it does not run as meant.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";

import { cleanup, REPO, until, world, write } from "./helpers.ts";

setDefaultTimeout(120_000);
afterAll(cleanup);

async function script(repo: string, args: string[], env: Record<string, string | undefined> = process.env) {
  const cmd = [process.execPath, join(repo, "app", "scripts", "verify.ts"), ...args];
  const p = Bun.spawn(cmd, { env, stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true });
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { code: await p.exited, out: out.trim(), err: err.trim() };
}

test("removing a folder never ends a program that got the pid of a dead run", async () => {
  const w = world();
  await w.feature();
  const other = Bun.spawn([process.execPath, "-e", "await Bun.sleep(100_000)"], { windowsHide: true });
  try {
    const dir = join(w.root, "run-1");
    cpSync(w.home, join(dir, "x", "home"), { recursive: true });
    const file = "x/home/features/feat/state.json";
    const state = JSON.parse(readFileSync(join(dir, file), "utf8"));
    write(dir, { [file]: JSON.stringify({ ...state, status: "running", pid: other.pid }) });
    expect((await script(REPO, ["--remove", dir])).code).toBe(0);
    expect(existsSync(dir)).toBe(false);
    expect([other.exitCode, other.signalCode]).toEqual([null, null]);
  } finally {
    other.kill();
  }
});

test("a thread that still waits for a place doesn't bring a removed folder back", async () => {
  const w = world();
  const dir = join(w.root, "run-2");
  w.env.LAZYASS_HOME = join(dir, "x", "home");
  write(w.env.LAZYASS_HOME, { "config.toml": "features = 1\n" });
  const [first, second] = [w.own("first", { build: [{ gate: "g" }] }), w.own("second")];
  await first.start();
  await first.atGate();
  expect(await second.start()).toStartWith("[second] queued");
  await until(() => existsSync(join(dir, "x", "home", "features", "second", "waiter.db"))); // its process is up
  expect((await script(REPO, ["--remove", dir])).code).toBe(0);
  await Bun.sleep(1500); // it looks twice a second
  expect(existsSync(dir)).toBe(false);
});

test("without the packages it says how to install them, and makes nothing", async () => {
  const w = world();
  const clone = join(w.root, "lazyass");
  for (const part of ["factory/package.json", "factory/src", "factory/test", "app/scripts"])
    cpSync(join(REPO, part), join(clone, part), { recursive: true });
  const app = join(realpathSync.native(clone), "app");
  expect(await script(clone, [])).toEqual({
    code: 1,
    out: "",
    err: `The page needs its packages first. Install them with: bun install --cwd "${app}"`,
  });
  expect(readdirSync(app)).toEqual(["scripts"]);
});

test("after an incomplete install it says what is missing, and what to do", async () => {
  const w = world();
  const clone = join(w.root, "lazyass");
  for (const part of ["factory", "app", ".github"])
    cpSync(join(REPO, part), join(clone, part), { recursive: true, filter: (path) => !path.includes("node_modules") });
  const react = join("app", "node_modules", "react");
  cpSync(join(REPO, react), join(clone, react), { recursive: true });
  const { code, out, err } = await script(clone, []);
  expect([code, out]).toEqual([1, ""]);
  expect(err).toContain('Could not resolve: "react-dom/client"');
  expect(err).toEndWith(`Install its packages again: bun install --cwd "${join(realpathSync.native(clone), "app")}"`);
  expect(err).not.toContain("Invalid URL");
});

test("its server never runs on the user's own threads or with a real agent", async () => {
  const w = world();
  const user = join(w.root, "user");
  mkdirSync(user);
  const env = { ...w.env, HOME: user, USERPROFILE: user };
  for (const wrong of [{ LAZYASS_HOME: undefined }, { LAZYASS_ADAPTER: undefined }]) {
    const said = await script(REPO, ["--serve", REPO], { ...env, ...wrong });
    expect([said.code, said.out]).toEqual([1, ""]);
    expect(said.err).toStartWith("--serve is only for this script itself");
  }
  expect(existsSync(join(user, ".lazyass"))).toBe(false);
});
