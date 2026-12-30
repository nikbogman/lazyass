// The Verifier's step, through the real command with a real start script and a fake agent.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";

import { claudeArgs } from "../src/agents/adapter.ts";
import { parseCause, parsePlan, parseVerified } from "../src/agents/parse.ts";
import { loadConfig } from "../src/config.ts";
import { killTree } from "../src/process.ts";
import { CAUSE, PLAN, REPORT } from "./fake.ts";
import { cleanup, CONFIG, running, sh, toml, until, world, write } from "./helpers.ts";

setDefaultTimeout(180_000);
afterAll(cleanup);

// Leaves a file and a changed tracked file behind, and prints something that must stay here.
const START = `import { appendFileSync, existsSync, writeFileSync } from "node:fs";
console.log("APP SECRET token=123");
if (existsSync("broken-app")) { console.log("Error: no database"); process.exit(1); }
writeFileSync("test-data.db", "rows");
appendFileSync("check.ts", "// touched by the app\\n");
const app = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("THE APP") });
appendFileSync(process.env.SCENARIO + "/app.pids", process.pid + "\\n");
console.log("ready http://127.0.0.1:" + app.port);
`;
const VERIFY = { map: ".lazyass/map", start: "bun scripts/verify.ts" };

const commit = (path: string, text = "x") => ({ write: { [path]: text }, commit: true });
const tasks = [commit("feature.txt", "done"), commit("part.txt")];
const blocking = (id: string, kind = "app") =>
  `## Blocking ${id} (${kind}): problem ${id}\nThe list shows nothing.\n\n`;
const found = (...ids: string[]) => REPORT.replace("## Already", ids.map((id) => blocking(id)).join("") + "## Already");

function make(scenario: object = {}, o: { config?: object; files?: Record<string, string> } = {}) {
  return world({
    config: o.config ?? { ...CONFIG, verify: VERIFY },
    files: { "scripts/verify.ts": START, ".lazyass/map/README.md": "Sign in as test / test-password.\n", ...o.files },
    scenario: { dispatch: ["feature"], build: tasks, ...scenario },
  });
}
type World = ReturnType<typeof world>;
const of = (w: World, agent: string) => w.calls().filter((c) => c.agent === agent);
const agents = (w: World) => w.calls().map((c) => c.agent);
const out = async (w: World, ...args: string[]) => (await w.cli(args)).out;
const start = (w: World) => w.cli(["start", "--name", "feat", "add the list"]);
// The real path: the temp folder may be a Windows short name.
const shots = (w: World) => join(realpathSync.native(w.home), "features", "feat", "screenshots");
const pids = (w: World) => readFileSync(join(w.scenario, "app.pids"), "utf8").trim().split("\n").map(Number);
/** Every app that was started has ended. */
const stopped = (w: World) => until(() => pids(w).every((pid) => !running(pid)), 30_000);
const body = (w: World) => w.gh()[0].body as string;

/** Nothing of the app or its check reached GitHub. */
function nothingLeaked(w: World) {
  const tree = w.files(w.origin, "lazyass/feat").join("\n");
  for (const part of ["test-data.db", ".png", "app.log", "verified.md"]) expect(tree).not.toContain(part);
  expect(sh(w.origin, "git", "log", "-p", "lazyass/feat", "--", "check.ts")).not.toContain("touched by the app");
  for (const part of ["APP SECRET", "screenshots", "shot-", "test-password", realpathSync.native(w.home)])
    expect(body(w)).not.toContain(part);
}

test("the Visible line", () => {
  const plan = PLAN.replace("## Task 1", "## Visible\nyes: the list\n\n## Task 1");
  expect(parsePlan(plan, true)).toMatchObject({ visible: { yes: true, why: "the list" }, tasks: { length: 2 } });
  expect(parseCause(`${CAUSE}\n## Visible\nNo: only the logs\n`, true)).toMatchObject({
    visible: { yes: false, why: "only the logs" },
  });
  // Required only when asked, and refused otherwise.
  for (const text of [
    PLAN,
    plan.replace("yes: the list", "maybe"),
    plan.replace("yes: the list", "yes:"),
    plan.replace("yes: the list", "yes: a\nand b"),
  ])
    expect("error" in parsePlan(text, true)).toBe(true);
  expect("error" in parsePlan(plan)).toBe(true);
  expect("error" in parseCause(CAUSE, true)).toBe(true);
  expect("error" in parseCause(`${CAUSE}\n## Visible\nyes: x\n`)).toBe(true);
});

test("the report format", () => {
  expect(parseVerified(REPORT)).toMatchObject({ findings: [], broken: "None" });
  expect(parseVerified(found("V1", "V2").replace("(app): problem V2", "(map): old name"))).toMatchObject({
    findings: [
      { id: "V1", blocking: true, title: "(app) problem V1" },
      { id: "V2", title: "(map) old name" },
    ],
  });
  expect(parseVerified("not checked: the browser would not start")).toEqual({
    notChecked: "the browser would not start",
  });
  const bad = [
    "",
    "All good.",
    "not checked:",
    "Summary\n" + REPORT,
    REPORT.replace("## Not tested\nNone\n", ""),
    REPORT.replace("## Tried\n- Opened the list: it says done.", "## Tried"),
    found("B1"),
    found("V0"),
    found("V1", "V1"),
    found("V1").replace(" (app)", ""),
    REPORT + "\n## Summary\nfine\n",
  ];
  for (const text of bad) expect([text, "error" in parseVerified(text)]).toEqual([text, true]);
});

test("verify in .lazyass/config.toml", () => {
  const w = world();
  const load = (verify: unknown) => {
    write(w.project, { ".lazyass/config.toml": toml({ ...CONFIG, verify }) });
    return loadConfig(w.project).verify;
  };
  expect(load(undefined)).toBeUndefined();
  expect(load({ ...VERIFY, map: "./.lazyass/map/" })).toEqual({ ...VERIFY, hosts: [] });
  expect(load({ start: "x" })).toEqual({ map: ".lazyass/map", start: "x", hosts: [] });
  expect(load({ ...VERIFY, map: "docs/features" })!.map).toBe("docs/features");
  expect(load({ ...VERIFY, hosts: ["image.tmdb.org"] })!.hosts).toEqual(["image.tmdb.org"]);
  const bad = [
    [],
    { map: "docs" },
    { start: "" },
    { ...VERIFY, map: ".lazyass" },
    { ...VERIFY, map: ".lazyass/features" }, // it would count as feature state
    { ...VERIFY, map: "../docs" },
    { ...VERIFY, map: "C:/docs" },
    { ...VERIFY, extra: 1 },
    { ...VERIFY, hosts: "a.com" },
    ...[
      "*",
      "*.tmdb.org",
      "localhost",
      "192.168.0.1",
      "10.1",
      "a.com , EXCLUDE *",
      "a.com:80",
      "https://a.com",
      "a..com",
    ].map((h) => ({ ...VERIFY, hosts: [h] })),
  ];
  for (const verify of bad) expect(() => load(verify)).toThrow(".lazyass/config.toml:");
});

test("the browser goes to Claude as an MCP server with only its tools allowed", () => {
  const permissions = { tools: ["Read"], allow: ["Read(./**)"], deny: ["Bash(git push:*)"] };
  const args = claudeArgs("standard", "medium", permissions, {
    name: "browser",
    command: ["bun", "browser.ts", "{}"],
    tools: ["open", "look"],
  });
  expect(JSON.parse(args[args.indexOf("--mcp-config") + 1]!)).toEqual({
    mcpServers: { browser: { type: "stdio", command: "bun", args: ["browser.ts", "{}"], alwaysLoad: true } },
  });
  expect(args[args.indexOf("--mcp-config") + 2]).toStartWith("--"); // it takes more than one value
  expect(args.slice(args.indexOf("--allowedTools") + 1, args.indexOf("--disallowedTools"))).toEqual([
    "Read(./**)",
    "mcp__browser__open",
    "mcp__browser__look",
  ]);
  expect(args).toContain("--strict-mcp-config");
  expect(claudeArgs("standard", "medium", permissions)).not.toContain("--mcp-config");
});

describe.concurrent("checked in the app", () => {
  test("a visible change that passes", async () => {
    const w = make();
    const done = await w.feature("add the list");

    expect(done).toStartWith("[feat] done");
    expect(done).toContain(`Screenshots: ${shots(w)}`);
    expect(agents(w)).toEqual(["dispatcher", "planner", "builder", "builder", "reviewer", "verifier"]);
    const [verifier] = of(w, "verifier");
    expect([verifier.level, verifier.effort]).toEqual(["standard", "medium"]);
    for (const part of [
      "add the list",
      "feature.txt says done",
      ".lazyass/map/README.md",
      "## What to look at\nthe list",
    ])
      expect(verifier.prompt).toContain(part);
    // The browser and its one file; no Bash.
    expect(verifier.permissions.tools).toEqual(["Read", "Edit", "Write", "Glob", "Grep"]);
    expect(verifier.permissions.allow).toEqual(["Read(./**)", "Edit(./.lazyass/verified.md)"]);
    for (const rule of [
      "Bash(git push:*)",
      "Read(./secrets/**)",
      "Edit(./lazyass.toml)",
      "Read(./.lazyass/progress.md)",
    ])
      expect(verifier.permissions.deny).toContain(rule);
    expect(verifier.mcp.name).toBe("browser");
    expect(verifier.mcp.tools).toEqual(["open", "look", "click", "type", "press", "wait", "screenshot", "problems"]);
    for (const builder of of(w, "builder")) {
      expect(builder.permissions.deny).toContain("Edit(./.lazyass/verified.md)");
      expect(builder.prompt).toContain("`.lazyass/map/` describes the app's screens");
    }
    expect(of(w, "reviewer")[0].prompt).toContain("A missing or wrong update is blocking.");
    expect(of(w, "planner")[0].prompt).toContain("## Visible");
    expect(JSON.parse(readFileSync(join(w.scenario, "app.jsonl"), "utf8"))).toMatchObject({
      page: "THE APP",
      shots: shots(w),
      hosts: [],
    });

    await stopped(w);
    expect(body(w)).toContain(
      "## Checked in the app\n### Tried\n- Opened the list: it says done.\n\n### Already broken before this change\nNone",
    );
    nothingLeaked(w);
    expect(existsSync(join(w.worktree(), "test-data.db"))).toBe(false);
    expect(sh(w.worktree(), "git", "status", "--porcelain")).toBe("");
    expect(
      w
        .log()
        .filter((e) => e.agent)
        .map((e) => e.step)
        .slice(4),
    ).toEqual(["review, round 1", "checking in the app"]);
  });

  test("a change that can't be seen", async () => {
    const w = make({ visible: false });
    expect(await w.feature()).toStartWith("[feat] done");
    expect(agents(w)).not.toContain("verifier");
    expect(body(w)).toContain(
      "## Not checked in the app\nthe change can't be seen in the app: only an internal change",
    );
    expect(existsSync(join(w.scenario, "app.pids"))).toBe(false);
  });

  test("a project without verify, and quick", async () => {
    const w = make({}, { config: CONFIG });
    const done = await w.feature();
    expect(done).toStartWith("[feat] done");
    expect(done).not.toContain("Screenshots:");
    expect(agents(w)).not.toContain("verifier");
    for (const call of w.calls()) expect(call.prompt).not.toMatch(/## Visible|Feature map/);
    expect(body(w)).toContain("## Not checked in the app\nthe project has no feature map");

    const q = make({ dispatch: ["ok"], build: [tasks[0]] });
    expect(await q.feature()).toStartWith("[feat] done");
    expect(agents(q)).toEqual(["dispatcher", "builder"]);
    expect(of(q, "builder")[0].prompt).toContain("## Feature map");
    expect(body(q)).toContain("## Not checked in the app\nquick changes are not checked");
  });

  test("a bugfix: a blocking finding is fixed, reviewed and verified again", async () => {
    const check = `if ((await Bun.file("feature.txt").text()) !== "done") process.exit(1);`;
    const cause = `${CAUSE.replace("Expect done in feature.txt.", "no test: only on screen")}\n## Visible\nyes: the first screen\n`;
    const w = make(
      {
        dispatch: ["bugfix"],
        cause: [cause],
        build: [commit("feature.txt", "done"), commit(".lazyass/map/list.md", "map")],
        review: ["## Note N1: naming\nSmall.\n", "## Note N1: naming\nStill small.\n"],
        verify: [
          REPORT.replace("## Already", blocking("V1", "map") + "## Already").replace("None", "- The clock is wrong."),
        ],
      },
      { files: { "feature.txt": "bad", "check.ts": check } },
    );
    expect(await w.feature()).toStartWith("[feat] done");

    expect(agents(w).slice(3)).toEqual(["reviewer", "verifier", "builder", "reviewer", "verifier"]);
    expect(of(w, "verifier")[0].prompt).toContain("## What to look at\nthe first screen");
    const fix = of(w, "builder")[1];
    expect(fix.level).toBe("strong");
    for (const part of ["### V1: (map) problem V1", "For a (map) finding, correct the map file."])
      expect(fix.prompt).toContain(part);
    expect(fix.prompt).not.toContain("APP SECRET");
    expect(of(w, "reviewer")[1].prompt).not.toContain("V1"); // not an id the Reviewer can use
    expect(of(w, "verifier")[1].prompt).toContain("## Findings of earlier checks\nV1 (map) problem V1");
    expect(body(w)).toContain("## Review\n2 review rounds.");
    expect(body(w)).toContain("## Notes from review\n### N1: naming\nStill small.");
    expect(body(w)).not.toContain("problem V1");
    // Only the screenshots of the last check.
    expect(readdirSync(shots(w))).toEqual(["shot-1.png"]);
    await stopped(w);
    expect(pids(w)).toHaveLength(2);
  });

  test("an app that does not start is the Builder's to fix, and its output stays here", async () => {
    const w = make({ build: [...tasks.slice(0, 1), commit("broken-app"), { delete: ["broken-app"], commit: true }] });
    expect(await w.feature()).toStartWith("[feat] done");

    expect(agents(w).slice(4)).toEqual(["reviewer", "builder", "reviewer", "verifier"]);
    const fix = of(w, "builder")[2];
    expect(fix.level).toBe("strong");
    for (const part of [
      "### V0: (app) The app does not start",
      "It ended before the app was ready.",
      "Error: no database",
    ])
      expect(fix.prompt).toContain(part);
    for (const call of [...of(w, "reviewer"), ...of(w, "verifier")]) expect(call.prompt).not.toContain("no database");
    expect(body(w)).toContain("## Checked in the app");
    expect(body(w)).not.toContain("no database");
    nothingLeaked(w);
  });

  test("an app that never starts stops after 3 reviews, and a wrong address is refused", async () => {
    const bad = `console.log("ready http://0.0.0.0:80"); setInterval(() => {}, 1000);`;
    const w = make(
      { build: [...tasks, commit("part.txt", "1"), commit("part.txt", "2")] },
      { files: { "scripts/verify.ts": bad } },
    );
    expect(await w.feature()).toStartWith(
      "[feat] stuck: The same finding was blocking in 3 reviews: V0 (app) The app does not start",
    );
    expect(agents(w)).not.toContain("verifier");
    expect(of(w, "builder")[2].prompt).toContain(
      'It printed "ready http://0.0.0.0:80": only http://127.0.0.1:<port> is accepted.',
    );
    expect(w.gh()[0].args).toContain("--draft");
    expect(body(w)).toContain("## Not checked in the app\nthe app did not start");
    expect(body(w)).not.toContain("0.0.0.0");
  });

  test("findings count towards the round limit", async () => {
    const ids = ["V1", "V2", "V3", "V4", "V5"];
    const w = make({
      verify: ids.map((id) => found(id)),
      build: [...tasks, ...[1, 2, 3, 4].map((n) => commit("part.txt", `${n}`))],
    });
    expect(await w.feature()).toStartWith("[feat] stuck: Still blocking after 5 review rounds: V5 (app) problem V5");
    expect(of(w, "verifier")).toHaveLength(5);
    expect(w.gh()[0].args).toContain("--draft");
    expect(body(w)).toContain("## Checked in the app");
    expect(body(w)).toContain("## Remaining blocking findings\n### V5: (app) problem V5");
    await stopped(w);
  });

  test.each([
    ["no browser", {}, "no browser is installed", 0],
    [
      "a browser that does not work",
      { verify: [{ text: "not checked: the browser would not start", shot: false }] },
      "the browser would not start",
      1,
    ],
    ["a failing Verifier", { verify: [{ fail: "crashed with APP SECRET" }] }, "the Verifier failed", 1],
    ["a Verifier that writes nonsense", { verify: ["fine", "fine"] }, "the Verifier's report was rejected twice", 2],
  ] as const)("does not block: %s", async (name, scenario, why, calls) => {
    const w = make(scenario);
    const env: Record<string, string> = name === "no browser" ? { LAZYASS_BROWSER: join(w.root, "nope") } : {};
    await w.cli(["start", "--name", "feat", "add the list"], { env });
    expect(await out(w, "status", "feat", "--wait")).toStartWith("[feat] done");
    expect(of(w, "verifier")).toHaveLength(calls);
    expect(w.gh()[0].args).not.toContain("--draft");
    expect(body(w)).toContain(`## Not checked in the app\n${why}`);
    expect(body(w)).not.toContain("APP SECRET");
    if (calls) await stopped(w);
  });

  test("a check without a screenshot is sent back", async () => {
    const w = make({ verify: [{ text: REPORT, shot: false }] });
    expect(await w.feature()).toStartWith("[feat] done");
    expect(of(w, "verifier")[1].prompt).toContain("Take at least one screenshot of the result.");
  });
});

describe.concurrent("stopping while the app is checked", () => {
  /** Runs until the Verifier stands at its gate, with the app up. */
  async function checking(verify: object, scenario: object = {}) {
    const w = make({ verify: [verify], ...scenario });
    await start(w);
    await w.atGate("v");
    expect(await out(w, "status", "feat")).toStartWith("[feat] running: checking in the app");
    expect(running(pids(w)[0]!)).toBe(true);
    return w;
  }

  test.each(["the run alone", "the whole tree"])("killed (%s) and run again", async (how) => {
    const w = await checking({ gate: "v", hang: true });
    if (how === "the run alone") process.kill(w.state().pid, "SIGKILL");
    else await killTree(w.state().pid);
    await stopped(w);
    expect(await out(w, "run", "feat")).toBe("[feat] done: https://github.example/pr/1");
    // Neither built nor reviewed again.
    expect(agents(w).slice(4)).toEqual(["reviewer", "verifier", "verifier"]);
    await stopped(w);
    expect(pids(w)).toHaveLength(2);
    nothingLeaked(w);
  });

  test("pause lets the check finish and stops the app", async () => {
    const w = await checking({ gate: "v" });
    expect(await out(w, "pause", "feat")).toBe("[feat] pausing after this task.");
    w.go("v");
    expect(await out(w, "status", "feat", "--wait")).toStartWith("[feat] paused by you");
    await stopped(w);
    await out(w, "resume", "feat");
    expect(await out(w, "status", "feat", "--wait")).toStartWith("[feat] done");
    expect(of(w, "verifier")).toHaveLength(1);
  });

  test("pause --now stops the app, and resume checks again", async () => {
    const w = await checking({ gate: "v", hang: true });
    await out(w, "pause", "feat", "--now");
    expect(await out(w, "status", "feat")).toStartWith("[feat] paused by you, at: checking in the app");
    await stopped(w);
    await out(w, "resume", "feat");
    expect(await out(w, "status", "feat", "--wait")).toStartWith("[feat] done");
    expect(of(w, "verifier")).toHaveLength(2);
    nothingLeaked(w);
  });

  test("cancel stops the app, keeps the screenshots and commits nothing of the app", async () => {
    const w = await checking({ gate: "v", hang: true });
    expect(await out(w, "cancel", "feat")).toContain("[feat] cancelled");
    await stopped(w);
    expect(await out(w, "status", "feat")).toContain(`Screenshots: ${shots(w)}`);
    expect(w.files(w.project, "lazyass/feat").join()).not.toContain("test-data.db");
    expect(sh(w.project, "git", "log", "-p", "lazyass/feat", "--", "check.ts")).not.toContain("touched by the app");
  });

  test("a change of direction needs a new check", async () => {
    const first = PLAN.replace("## Task 1", "## Visible\nyes: the list\n\n## Task 1");
    const revised = first + "\n## Task 3: The other way\nDo it.\n";
    const w = await checking({ gate: "v" }, { plan: [first, revised], build: [...tasks, commit("other.txt")] });
    await w.cli(["steer", "feat", "do it the other way"]);
    w.go("v");
    expect(await out(w, "status", "feat", "--wait")).toStartWith("[feat] done");
    expect(of(w, "verifier")).toHaveLength(2);
    await stopped(w);
  });
});
