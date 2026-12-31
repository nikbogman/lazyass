// The live line: what a working agent, `setup` or `check` shows that it does.
import { afterAll, afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { claudeAnswer, toolCallsIn } from "../src/agents/adapter.ts";
import { exec, killTree } from "../src/process.ts";
import { cleanup, CONFIG, until, world, write } from "./helpers.ts";

setDefaultTimeout(180_000);

const servers: ReturnType<typeof Bun.spawn>[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map(async (p) => (await killTree(p.pid), p.exited)));
});
afterAll(cleanup);

type World = ReturnType<typeof world>;

/** The threads as the API has them, from a server of this world. */
async function api(w: World) {
  const server = join(import.meta.dir, "..", "src", "api", "server.ts");
  const code = `import { serveApi } from ${JSON.stringify(server)};
console.log(JSON.stringify(serveApi({ port: 0 })));`;
  const p = Bun.spawn([process.execPath, "-e", code], { env: w.env, stdout: "pipe", windowsHide: true });
  servers.push(p);
  const first = await p.stdout.getReader().read();
  const { url, key } = JSON.parse(new TextDecoder().decode(first.value)) as { url: string; key: string };
  return async () => (await fetch(`${url}/v1/threads`, { headers: { Authorization: `Bearer ${key}` } })).text();
}
const liveOf = (body: string) => JSON.parse(body).threads[0].live as { text: string; since: number } | undefined;

const status = async (w: World) => (await w.cli(["status", "feat"])).out;
const shows = (w: World, line: string) => until(async () => (await status(w)).includes(`Now: ${line} (`), 60_000);
const liveFile = (w: World) => join(w.home, "features", "feat", "live.json");

test("the line follows the agent, and never shows what may not be shown", async () => {
  const long = `src/${"a-rather-long-folder-name/".repeat(4)}films.ts`;
  // Each differs from the one before it, so each is seen to have been written.
  const calls = [
    [{ kind: "read", path: "check.ts" }, "Reading `check.ts`"],
    [{ kind: "change", path: ".env" }, "Changing a file"],
    [{ kind: "read", path: "secrets/key.txt" }, "Reading a file"],
    [{ kind: "run", command: "curl -H 'token: SECRET123' example.invalid" }, "Running a command"],
    [{ kind: "read", path: "local/notes.txt" }, "Reading a file"],
    [{ kind: "change", path: "../outside.txt" }, "Changing a file"],
    [{ kind: "read", path: join(import.meta.dir, "helpers.ts") }, "Reading a file"],
    [{ kind: "change", path: long }, `Changing \`${long}\``],
    [{ kind: "run", command: "bun check.ts" }, "Running `bun check.ts`"],
    [{ kind: "search" }, "Searching the files"],
    [{ kind: "read", path: "a`b" }, "Reading a file"],
  ] as const;
  const tools = calls.map(([call], i) => ({ ...call, gate: `t${i}` }));
  const w = world({
    config: { ...CONFIG, copy: [".env"] },
    scenario: { build: [{ tools, write: { "feature.txt": "done" }, commit: true }] },
  });
  write(w.project, { ".env": "A=1\n" });
  const threads = await api(w);
  await w.cli(["start", "--name", "feat", "add the feature"]);
  for (const [i, [, line]] of calls.entries()) {
    await w.atGate(`t${i}`);
    await shows(w, line);
    const body = await threads();
    expect(liveOf(body)?.text).toBe(line);
    expect(body).not.toMatch(/SECRET123|key\.txt|notes\.txt|outside\.txt|helpers\.ts|\.env/);
    w.go(`t${i}`);
  }
  await w.cli(["status", "feat", "--wait"]);
  expect(await status(w)).not.toContain("Now:");
  expect(liveOf(await threads())).toBeUndefined();
  expect(existsSync(liveFile(w))).toBe(false);
});

test("setup and check have a line, and it is gone with the process", async () => {
  const wait = `const gate = \`\${process.env.SCENARIO}/go-\${process.argv[2]}\`;
while (!(await Bun.file(gate).exists())) await Bun.sleep(50);
`;
  const config = { ...CONFIG, setup: ["bun wait.ts setup"], check: ["bun wait.ts check"] };
  const w = world({ config, files: { "wait.ts": wait } });
  const threads = await api(w);
  await w.cli(["start", "--name", "feat", "add the feature"]);
  await shows(w, "Running `bun wait.ts setup`");
  w.go("setup");
  await shows(w, "Running `bun wait.ts check`");

  await killTree(w.state().pid);
  await until(async () => (await status(w)).includes("dead:"));
  expect(await status(w)).not.toContain("Now:");
  expect(liveOf(await threads())).toBeUndefined();
  // Left behind, and the next run doesn't take it for its own.
  expect(existsSync(liveFile(w))).toBe(true);
  w.go("check");
  await w.cli(["resume", "feat"]);
  await w.cli(["status", "feat", "--wait"]);
  expect(w.state().status).toBe("done");
});

// Written after the CLI's documentation of `stream-json`, not recorded from a real run.
const events = (...all: object[]) => all.map((e) => JSON.stringify(e)).join("\n") + "\n";
const init = { type: "system", subtype: "init", tools: ["Read"] };
const says = (content: object[], more: object = {}) => ({ type: "assistant", message: { content }, ...more });
const use = (name: string, input: object) => says([{ type: "tool_use", id: "t", name, input }]);
const result = {
  type: "result",
  subtype: "success",
  is_error: false,
  result: "Done.",
  total_cost_usd: 0.5,
  usage: { output_tokens: 7 },
  modelUsage: { "claude-sonnet": {} },
  permission_denials: [{ tool_name: "Bash" }],
};
const LIMIT = "You've hit your session limit · resets 3:45pm";

test("what a run of the CLI came to is read from its events", () => {
  const whole = events(init, use("Read", { file_path: "a.ts" }), { type: "user" }, result);
  expect(claudeAnswer({ code: 0, out: whole, err: "" }, "standard")).toEqual({
    ok: true,
    text: "Done.",
    resetsAt: undefined,
    model: "claude-sonnet",
    usage: { output_tokens: 7 },
    costUsd: 0.5,
    denials: [{ tool_name: "Bash" }],
  });

  const cut = whole.slice(0, -40);
  const broken = claudeAnswer({ code: 1, out: cut, err: "" }, "standard");
  expect(broken).toMatchObject({ ok: false, resetsAt: undefined, model: "sonnet", denials: [] });
  expect(broken.text).toStartWith('{"type":"result"');
  expect(claudeAnswer({ code: 1, out: cut, err: "boom" }, "standard").text).toBe("boom");
  expect(claudeAnswer({ code: 3, out: events(init), err: "" }, "standard").text).toBe("claude exited with 3");
  expect(claudeAnswer({ code: 1, out: "Not logged in\n", err: "" }, "standard").text).toBe("Not logged in");

  const limited = events(init, { ...result, is_error: true, result: LIMIT });
  expect(claudeAnswer({ code: 1, out: limited, err: "" }, "standard")).toMatchObject({ ok: false, text: LIMIT });
  expect(claudeAnswer({ code: 1, out: limited, err: "" }, "standard").resetsAt).toBeGreaterThan(Date.now());
  const noResult = events(init, says([{ type: "text", text: LIMIT }], { error: "rate_limit" }));
  expect(claudeAnswer({ code: 1, out: noResult, err: "" }, "standard").resetsAt).toBeGreaterThan(Date.now());
  // The agent's own words are no limit.
  const own = events(init, says([{ type: "text", text: LIMIT }]));
  expect(claudeAnswer({ code: 1, out: own, err: "" }, "standard").resetsAt).toBeUndefined();
});

test("tool calls become our own kinds", () => {
  const kind = (name: string, input: object = {}) => toolCallsIn(JSON.stringify(use(name, input)))[0];
  expect(kind("Read", { file_path: "a" })).toEqual({ kind: "read", path: "a" });
  expect(kind("Write", { file_path: "a", content: "SECRET123" })).toEqual({ kind: "change", path: "a" });
  expect(kind("Bash", { command: "ls" })).toEqual({ kind: "run", command: "ls" });
  expect(kind("Grep", { pattern: "x" })).toEqual({ kind: "search" });
  expect(kind("mcp__browser__click")).toEqual({ kind: "browse" });
  expect(kind("Something")).toEqual({ kind: "other" });
  expect(toolCallsIn('{"type":"assistant","message":{"content":[{"type":"tool_')).toEqual([]);
  expect(toolCallsIn("plain words")).toEqual([]);
});

test("the lines of a program are given while it runs", async () => {
  const w = world();
  const gate = join(w.root, "seen");
  const program = `process.stdout.write("first\\nhalf");
while (!(await Bun.file(${JSON.stringify(gate)}).exists())) await Bun.sleep(20);`;
  const lines: string[] = [];
  const run = await exec([process.execPath, "-e", program], {
    cwd: w.root,
    timeoutMs: 30_000,
    onLine: (line) => (lines.push(line), writeFileSync(gate, "")),
  });
  expect(run).toMatchObject({ code: 0, out: "first\nhalf" });
  expect(lines).toEqual(["first"]);
});
