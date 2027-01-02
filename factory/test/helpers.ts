import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

import { lockFile } from "../src/lock.ts";

export const REPO = dirname(dirname(import.meta.dir));

const temps: string[] = [];

/** Whether the process that reads for a paused feature holds its file. */
function isReading(feature: string) {
  const file = join(feature, "reader.db");
  if (!existsSync(file)) return false;
  const held = lockFile(file, 0);
  held?.close();
  return !held;
}

/** A test that gave up early leaves its runs going, and features waiting in the queue. */
function stopRuns(dir: string) {
  const features = join(dir, "home", "features");
  const all = (existsSync(features) ? readdirSync(features) : []).flatMap((name) => {
    const file = join(features, name, "state.json");
    try {
      return [{ file, s: JSON.parse(readFileSync(file, "utf8")) }];
    } catch {
      return [];
    }
  });
  // The waiting ones first, so that none starts when a run is stopped. They end once they are no longer queued.
  let waiting = false;
  for (const { file, s } of all)
    if (s.status === "queued" || (s.status === "running" && !s.pid)) {
      writeFileSync(file, JSON.stringify({ ...s, status: "cancelled" }));
      waiting = true;
    }
  for (const { file, s } of all) {
    // A paused one has a process too while it reads a message.
    const isAt = s.status === "running" || (s.status === "paused" && isReading(dirname(file)));
    if (!isAt || !s.pid || !running(s.pid)) continue;
    if (process.platform === "win32")
      Bun.spawnSync(["taskkill", "/PID", String(s.pid), "/T", "/F"], { windowsHide: true });
    else process.kill(s.pid, "SIGKILL");
  }
  if (waiting) Bun.sleepSync(1000);
}

/** Test files call this from afterAll. */
export function cleanup() {
  made = undefined;
  for (const dir of temps.splice(0)) {
    stopRuns(dir);
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    } catch {
      // a finishing run may still hold a file
    }
  }
}

export function sh(cwd: string, ...cmd: string[]): string {
  const p = Bun.spawnSync(cmd, { cwd, windowsHide: true });
  if (p.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${p.stderr.toString()}`);
  return p.stdout.toString().trim();
}

export function write(dir: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

export const CONFIG = { check: ["bun check.ts"], offLimits: ["secrets/**"], preview: "bun dev", deploy: "bun ship" };

export const toml = (config: object): string => (Bun.TOML as any).stringify(config);

let made: string | undefined;
function template(): string {
  if (made) return made;
  const root = mkdtempSync(join(tmpdir(), "la-template-"));
  const project = join(root, "project");
  write(project, {
    ".lazyass/config.toml": toml(CONFIG),
    ".gitignore": ".env\nlocal/\n",
    "check.ts": `const f = Bun.file("feature.txt");
if (!(await f.exists()) || (await f.text()) !== "done") { console.log("CHECK SAYS: not done"); process.exit(1); }
`,
  });
  sh(root, "git", "init", "-q", "--bare", "-b", "main", join(root, "origin.git"));
  sh(project, "git", "init", "-q", "-b", "main");
  for (const [k, v] of [
    ["user.name", "test"],
    ["user.email", "test@example.invalid"],
    ["core.autocrlf", "false"],
    ["commit.gpgsign", "false"],
  ])
    sh(project, "git", "config", k!, v!);
  sh(project, "git", "add", "-A");
  sh(project, "git", "commit", "-q", "-m", "first");
  sh(project, "git", "remote", "add", "origin", join(root, "origin.git"));
  sh(project, "git", "push", "-q", "origin", "main");
  temps.push(root);
  return (made = root);
}

/** Commits files to `main` in the project and pushes, as somebody else's merged work would. */
export function commitToMain(project: string, files: Record<string, string>, message = "move main") {
  write(project, files);
  sh(project, "git", "add", "-A", "-f", "--", ...Object.keys(files));
  sh(project, "git", "commit", "-q", "-m", message);
  sh(project, "git", "push", "-q", "origin", "main");
}

/** A project with a bare origin, a LAZYASS_HOME, a scripted fake and a stub gh, all in one temp folder. */
export function world(o: { scenario?: object; config?: object; files?: Record<string, string> } = {}) {
  const root = mkdtempSync(join(tmpdir(), "la-test-"));
  temps.push(root);
  const [project, origin, home, scenario, bin] = ["project", "origin.git", "home", "scenario", "bin"].map((d) =>
    join(root, d),
  ) as [string, string, string, string, string];
  for (const d of [home, scenario, bin]) mkdirSync(d);
  cpSync(template(), root, { recursive: true });
  const gitConfig = join(project, ".git", "config");
  writeFileSync(
    gitConfig,
    readFileSync(gitConfig, "utf8").replace(/url = .*/, () => `url = ${origin.replaceAll("\\", "/")}`),
  );
  write(project, { ".lazyass/config.toml": toml(o.config ?? CONFIG), ...o.files });
  if (o.config || o.files) {
    sh(project, "git", "add", "-A");
    sh(project, "git", "commit", "-q", "-m", "setup");
    sh(project, "git", "push", "-q", "origin", "main");
  }
  write(scenario, { "scenario.json": JSON.stringify(o.scenario ?? {}) });
  const stub = join(REPO, "factory", "test", "gh-stub.ts");
  if (process.platform === "win32") write(bin, { "gh.cmd": `@"${process.execPath}" "${stub}" %*\r\n` });
  else {
    write(bin, { gh: `#!/bin/sh\nexec "${process.execPath}" "${stub}" "$@"\n` });
    chmodSync(join(bin, "gh"), 0o755);
  }

  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k.toUpperCase() !== "PATH") env[k] = v;
  delete env.CLAUDE_CONFIG_DIR;
  Object.assign(env, {
    PATH: bin + delimiter + process.env.PATH,
    LAZYASS_HOME: home,
    LAZYASS_BROWSER: process.execPath, // any file: the fake Verifier opens no browser
    LAZYASS_ADAPTER: "fake",
    LAZYASS_FAKE: join(REPO, "factory", "test", "fake.ts"),
    SCENARIO: scenario,
  });

  async function cli(
    args: string[],
    opts: { cwd?: string; stdin?: string; env?: Record<string, string>; clone?: string } = {},
  ) {
    const p = Bun.spawn([process.execPath, join(opts.clone ?? REPO, "factory", "src", "cli.ts"), ...args], {
      cwd: opts.cwd ?? project,
      env: { ...env, ...opts.env },
      stdin: opts.stdin === undefined ? "ignore" : new TextEncoder().encode(opts.stdin),
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    return { code: await p.exited, out: out.trim(), err: err.trim() };
  }

  const jsonl = (file: string): any[] =>
    existsSync(file)
      ? readFileSync(file, "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l))
      : [];
  const state = (name = "feat") => JSON.parse(readFileSync(join(home, "features", name, "state.json"), "utf8"));
  const remoteBranch = (name = "feat") => sh(origin, "git", "branch", "--list", `lazyass/${name}`);
  const files = (repo: string, ref: string) => sh(repo, "git", "ls-tree", "-r", "--name-only", ref).split("\n");

  /**
   * `status`, once no run is going on. `status --wait` also returns while one runs and has an open question, so a test
   * that needs "waiting" waits for the status itself.
   */
  async function atRest(name = "feat") {
    await until(() => !["running", "queued"].includes(state(name).status), 150_000);
    return (await cli(["status", name])).out;
  }

  /** A feature with agents of its own, for tests with several: the fake counts calls per scenario folder. */
  function own(name: string, agents: object = {}) {
    const dir = join(root, `scenario-${name}`);
    write(dir, { "scenario.json": JSON.stringify(agents) });
    const run = async (...args: string[]) => (await cli(args, { env: { SCENARIO: dir } })).out;
    return {
      name,
      /** `lazyass` with this feature's agents, which a run launched by the command gets too. */
      run,
      start: () => run("start", "--name", name, "add the feature"),
      status: () => run("status", name),
      atRest: () => atRest(name),
      calls: () => jsonl(join(dir, "calls.jsonl")),
      isAtGate: (gate = "g") => existsSync(join(dir, `at-${gate}`)),
      atGate: (gate = "g") => until(() => existsSync(join(dir, `at-${gate}`)), 150_000),
      go: (gate = "g") => writeFileSync(join(dir, `go-${gate}`), ""),
    };
  }

  return {
    atRest,
    own,
    root,
    project,
    origin,
    home,
    scenario,
    env,
    cli,
    state,
    remoteBranch,
    files,
    worktree: (name = "feat") => join(home, "worktrees", name),
    calls: () => jsonl(join(scenario, "calls.jsonl")),
    gh: () => jsonl(join(scenario, "gh.jsonl")),
    log: (name = "feat") => jsonl(join(home, "features", name, "log.jsonl")),
    /** Waits until a scripted agent stands at its gate. */
    atGate: (gate: string) => until(() => existsSync(join(scenario, `at-${gate}`)), 150_000),
    go: (gate: string) => writeFileSync(join(scenario, `go-${gate}`), ""),
    /** Starts a feature and waits for its end. */
    async feature(words = "add the feature", extra: string[] = []) {
      const started = await cli(["start", "--name", "feat", ...extra, words]);
      if (started.code !== 0) throw new Error(started.err);
      const ended = await cli(["status", "feat", "--wait"]);
      if (ended.code !== 0) throw new Error(`status failed: ${ended.err}`);
      return ended.out;
    },
  };
}

export async function until<T>(probe: () => T | Promise<T>, ms = 60_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await probe();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out waiting");
    await Bun.sleep(100);
  }
}

export const running = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
