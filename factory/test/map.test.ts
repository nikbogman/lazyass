// `lazyass map`, `map check` and the status line, through the real command with a fake agent.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { cpSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { MAP_REPORT } from "./fake.ts";
import { cleanup, CONFIG, REPO, running, sh, toml, until, world, write } from "./helpers.ts";

setDefaultTimeout(180_000);
afterAll(cleanup);

const START = `if (await Bun.file("broken-app").exists()) { console.log("Error: no database"); process.exit(1); }
const app = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("THE APP") });
await Bun.write(process.env.SCENARIO + "/app.pids", String(process.pid));
console.log("ready http://127.0.0.1:" + app.port);
`;
const VERIFY = { map: "docs/features", start: "bun scripts/verify.ts" };
const feature = (covers: string) => `---\ncovers: ${covers}\nchecked: 2026-12-27\n---\nThe list.\n`;

function make(scenario: object = {}, files: Record<string, string> = {}) {
  return world({
    config: { ...CONFIG, verify: VERIFY },
    files: {
      "scripts/verify.ts": START,
      "docs/features/README.md": "Sign in as test.\n",
      "docs/features/list.md": feature("feature.txt, ui/*.tsx"),
      "ui/a.tsx": "a",
      "feature.txt": "bad",
      ...files,
    },
    scenario,
  });
}
type World = ReturnType<typeof world>;
const commit = (w: World) => (sh(w.project, "git", "add", "-A"), sh(w.project, "git", "commit", "-q", "-m", "change"));
const appStopped = (w: World) =>
  until(() => !running(Number(readFileSync(join(w.scenario, "app.pids"), "utf8"))), 30_000);
const stateDir = (w: World) => join(w.home, "maps", readdirSync(join(w.home, "maps"))[0]!);

describe.concurrent("the map", () => {
  test("what changed since the map described it", async () => {
    const w = make();
    const map = async () => (await w.cli(["map"])).out;
    expect(await map()).toBe("The map is up to date (1 file).");

    write(w.project, { "ui/a.tsx": "b", "ui/b.tsx": "b", "ui/c.tsx": "c", "ui/deep/d.tsx": "d", "other.ts": "x" });
    commit(w);
    expect(await map()).toBe("1 of 1 map file is behind the code:\n- list.md: ui/a.tsx, ui/b.tsx (+1 more)");

    // Edited, or new: not committed yet.
    write(w.project, {
      "docs/features/list.md": feature("ui/*.tsx") + "More.\n",
      "docs/features/new.md": feature("other.ts"),
    });
    expect(await map()).toBe("The map is up to date (2 files).");
  });

  test("patterns that are hostile or match nothing", async () => {
    const hostile = [":(exclude)ui/a.tsx", "../x", "--output=stolen", "/etc/passwd", "gone.tsx"];
    const w = make(
      {},
      { "docs/features/list.md": feature(hostile.join(", ")), "docs/features/bare.md": "No frontmatter.\n" },
    );
    write(w.project, { "other.ts": "x" });
    commit(w);
    const r = await w.cli(["map"]);
    expect(r.code).toBe(0);
    expect(r.out).toBe(
      [
        "The map is up to date (2 files).",
        'No "covers", so not compared: bare.md',
        ...hostile.map((p) => `list.md: "${p}" in "covers" matches no tracked file.`),
      ].join("\n"),
    );
    expect(existsSync(join(w.project, "stolen"))).toBe(false);
  });

  test("no map", async () => {
    const w = world();
    for (const args of [["map"], ["map", "check"]]) {
      const r = await w.cli(args);
      expect([r.code, r.err.includes("factory-map skill")]).toEqual([1, true]);
    }
  });

  test("status of a done feature says how many screens the map is behind", async () => {
    const w = make({ visible: false });
    await w.feature(); // quick: it changes feature.txt, which list.md covers
    expect((await w.cli(["status", "feat"])).out).toContain("Map: 1 screen changed since the map last described it.");
    expect(w.gh()[0].body).not.toContain("Map:");
  });

  test("check reports, retries a bad report, stops the app and leaves the project alone", async () => {
    const w = make({ map: ["All fine.", `Here it is.\n\n${MAP_REPORT}`] });
    write(w.project, {
      "docs/features/list.md": feature("ui/a.tsx"),
      "untracked.txt": "mine",
      ".env": "KEY=1",
      "local/key": "k",
    });
    const before = sh(w.project, "git", "status", "--porcelain");

    const r = await w.cli(["map", "check", "list.md"]);
    expect(r.err).toBe("");
    expect(r.out).toBe(
      `${MAP_REPORT.trim()}\n\nScreenshots: ${join(stateDir(w), "screenshots")}`.replace(
        w.home,
        r.out.match(/Screenshots: (.*)[\\/]maps/)![1]!,
      ),
    );
    const calls = w.calls();
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      agent: "mapper",
      level: "standard",
      effort: "medium",
      permissions: { tools: ["Read", "Glob", "Grep"], allow: ["Read(./**)"] },
    });
    for (const rule of ["Read(./secrets/**)", "Read(./lazyass.toml)", "Read(./.env)", "Read(./local/**)"])
      expect(calls[0].permissions.deny).toContain(rule);
    expect(calls[0].prompt).toContain("- `docs/features/list.md`");
    expect(calls[1].prompt).toContain("## Your last report was rejected");

    await appStopped(w);
    expect(sh(w.project, "git", "status", "--porcelain")).toBe(before);
    expect(readFileSync(join(w.project, "untracked.txt"), "utf8")).toBe("mine");
    expect(readFileSync(join(w.project, "docs/features/list.md"), "utf8")).toBe(feature("ui/a.tsx"));
    expect(readFileSync(join(stateDir(w), "log.jsonl"), "utf8")).toContain('"model":"fake"');
    expect(existsSync(join(stateDir(w), "browser"))).toBe(false);
  });

  test("check runs the Mapper at the project's level", async () => {
    const w = make({}, { ".lazyass/config.toml": toml({ ...CONFIG, level: "max", verify: VERIFY }) });
    expect((await w.cli(["map", "check"])).code).toBe(0);
    expect(w.calls().map((c) => [c.agent, c.level])).toEqual([["mapper", "max"]]);
    await appStopped(w);
  });

  test("check refuses a second one, a file that isn't in the map, and a bad report twice", async () => {
    const w = make({ map: [{ gate: "m" }, "nonsense", "more nonsense"] });
    for (const file of ["README.md", "../list.md", "nope.md"])
      expect((await w.cli(["map", "check", file])).err).toContain("Not a feature file");

    const first = w.cli(["map", "check"]);
    await w.atGate("m");
    expect((await w.cli(["map", "check"])).err).toContain("already running");
    w.go("m");
    expect((await first).code).toBe(0);

    const bad = await w.cli(["map", "check"]);
    expect(bad.code).toBe(1);
    expect(bad.err).toContain("rejected twice");
    expect(bad.err).toContain("more nonsense");
    await appStopped(w);
  });

  test("check waits for a usage limit and goes on by itself", async () => {
    // The limit in between is no attempt: the bad report gets its retry.
    const w = make({ map: [{ limit: 500 }, "nonsense", { limit: 500 }, MAP_REPORT] });
    const r = await w.cli(["map", "check"]);
    expect([r.code, r.out.startsWith(MAP_REPORT.trim())]).toEqual([0, true]);
    expect(r.err.match(/Waiting for a Claude usage limit, until .*\d/g)).toHaveLength(2);
    const prompts = w.calls().map((c) => c.prompt);
    expect(prompts).toHaveLength(4);
    expect([prompts[1], prompts[3]]).toEqual([prompts[0], prompts[2]]);
    await appStopped(w);
  });

  test("Ctrl+C while check waits stops the app and removes the profile", async () => {
    const w = make({ map: [{ limit: 3_600_000 }] });
    // Windows can't send another process a Ctrl+C, so this one raises it itself.
    write(w.scenario, {
      "ctrl-c.ts": `import { existsSync } from "node:fs";
setInterval(() => { if (existsSync(process.env.SCENARIO + "/go-c")) process.emit("SIGINT", "SIGINT"); }, 100);
process.argv.splice(2, Infinity, "map", "check");
await import(${JSON.stringify(join(REPO, "factory", "src", "cli.ts"))});
`,
    });
    const check = Bun.spawn([process.execPath, join(w.scenario, "ctrl-c.ts")], {
      cwd: w.project,
      env: w.env,
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true,
    });
    const err = check.stderr.getReader();
    expect(new TextDecoder().decode((await err.read()).value)).toContain("Waiting for a Claude usage limit");
    expect(running(Number(readFileSync(join(w.scenario, "app.pids"), "utf8")))).toBe(true);
    const profile = join(stateDir(w), "browser");
    write(profile, { Cookies: "c" });
    w.go("c");
    expect(await check.exited).toBe(130);
    expect(existsSync(profile)).toBe(false);
    await appStopped(w);
  });

  test("check of an app that does not start", async () => {
    const w = make();
    write(w.project, { "broken-app": "" });
    const broken = await w.cli(["map", "check"]);
    expect(broken.code).toBe(1);
    for (const part of ["It ended before the app was ready.", "Error: no database", "app.log"])
      expect(broken.err).toContain(part);
    expect(w.calls()).toHaveLength(0);
  });

  test("install links every skill, and one refusal stops no other", async () => {
    const w = world();
    const clone = join(w.root, "clone");
    for (const part of ["factory/src", "skills/factory"])
      cpSync(join(REPO, part), join(clone, part), { recursive: true });
    write(clone, { "skills/second/SKILL.md": "s" });
    write(w.root, { "claude/skills/factory/SKILL.md": "mine" });
    const r = await w.cli(["install"], { clone, env: { CLAUDE_CONFIG_DIR: join(w.root, "claude") } });
    expect([r.code, r.err.includes("already exists"), r.out.includes("Linked")]).toEqual([1, true, true]);
    expect(readFileSync(join(w.root, "claude", "skills", "second", "SKILL.md"), "utf8")).toBe("s");
  });
});
