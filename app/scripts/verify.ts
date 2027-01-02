// Starts the page with made-up projects and threads, for lazyass's own Verifier: `bun app/scripts/verify.ts`.
// The agents are the scripted ones of the tests, `gh` is their stub, and everything is in a folder that git ignores.
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

import { isReaderUp, isUp, lockFile } from "../../factory/src/lock.ts";
import { killTree } from "../../factory/src/process.ts";
import { pauseFile, pending } from "../../factory/src/run/mail.ts";
import { load, type State } from "../../factory/src/state.ts";
import { CONFIG, REPO, sh, toml, until, world, write } from "../../factory/test/helpers.ts";
import { picture } from "./picture.ts";

const HOURS = 60 * 60_000;
// Windows and WSL may share this clone, and neither sees the locks of the other.
const ALL = join(REPO, "app", "node_modules", ".verify", process.platform);

function fail(why: string): never {
  console.error(why);
  process.exit(1);
}

/** Ends what runs in a folder and removes it, once the start that made it has ended. */
async function remove(dir: string, waitMs: number) {
  const held = lockFile(join(dir, "lock.db"), waitMs);
  if (!held) return;
  held.close();
  for (let tries = 0; tries < 10 && existsSync(dir); tries++) {
    try {
      const homes = readdirSync(dir).map((name) => join(dir, name, "home"));
      for (const home of homes.filter((h) => existsSync(join(h, "features")))) {
        process.env.LAZYASS_HOME = home;
        const states = readdirSync(join(home, "features")).flatMap((name) => load(name) ?? []);
        // First, so that none takes a place that comes free. They end by themselves without a state.
        for (const s of states) if (s.status === "queued") rmSync(join(home, "features", s.name, "state.json"));
        // After a run its pid may belong to any program.
        // A paused one has a process too while it reads a message.
        for (const s of states)
          if (s.pid && (s.status === "running" ? isUp(s) : s.status === "paused" && isReaderUp(s.name)))
            await killTree(s.pid);
      }
      rmSync(dir, { recursive: true, force: true });
    } catch {
      await Bun.sleep(1000); // something still ends, was just starting, or removes this too
    }
  }
}

/** The page and its API, from a copy of lazyass that has only the made-up projects next to it. */
async function serve(clone: string) {
  if (!process.env.LAZYASS_HOME || process.env.LAZYASS_ADAPTER !== "fake")
    fail("--serve is only for this script itself: it needs a LAZYASS_HOME of its own and the scripted agents.");
  const from = (file: string) => import(pathToFileURL(join(clone, file)).href) as Promise<unknown>;
  const { serveApi } = (await from("factory/src/api/server.ts")) as typeof import("../../factory/src/api/server.ts");
  const { buildPage } = (await from("app/server/page.ts")) as typeof import("../server/page.ts");
  const { url, key } = serveApi({ port: 0, page: await buildPage() });
  console.log(`${url} ${key}`);
  // On Linux it would go on without the script that started it.
  const starter = process.ppid;
  setInterval(() => {
    try {
      process.kill(starter, 0);
    } catch {
      process.exit();
    }
  }, 1000);
}

/**
 * Starts that server in a process of its own: a program is looked for in the PATH that its process started with, and the
 * real `gh` must never be found.
 */
async function startServer(clone: string, env: Record<string, string>) {
  for (const part of ["factory/package.json", "factory/src", "factory/agents", "factory/recipes"])
    cpSync(join(REPO, part), join(clone, part), { recursive: true });
  for (const part of ["app/package.json", "app/server", "app/page", ".github/logo.svg"])
    cpSync(join(REPO, part), join(clone, part), { recursive: true });
  symlinkSync(join(REPO, "app", "node_modules"), join(clone, "app", "node_modules"), "junction");
  const p = Bun.spawn([process.execPath, import.meta.path, "--serve", clone], {
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
    windowsHide: true,
  });
  const first = await p.stdout.getReader().read();
  const [url, key = ""] = new TextDecoder().decode(first.value).trim().split(" ");
  // What the build said is there already: it shares stderr.
  if (!url) fail(`The page could not be built. Install its packages again: bun install --cwd "${join(REPO, "app")}"`);
  void p.exited.then((code) => process.exit(code));
  return { url, key };
}

/** An address that lets in whoever opens it. It adds the key, and leaves every other check to the server. */
function open({ url, key }: { url: string; key: string }): string {
  const { host } = new URL(url);
  const door = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch(request, { port }) {
      const headers = new Headers(request.headers);
      headers.set("authorization", `Bearer ${key}`);
      // A foreign name or website stays as it is, and is refused.
      if (headers.get("host") === `127.0.0.1:${port}`) headers.set("host", host);
      if (headers.get("origin") === `http://127.0.0.1:${port}`) headers.set("origin", url);
      const { pathname, search } = new URL(request.url);
      const { method, body, signal } = request;
      return fetch(url + pathname + search, { method, headers, body, signal, redirect: "manual" });
    },
  });
  return `http://127.0.0.1:${door.port}`;
}

const PLAN = `## Files
- list.ts

## Depends on
None

## Visible
no: this is a made-up project without a page

## Task 1: Save the choice
Keep it between visits.

## Task 2: Show it in the list
A button above the list.

## Task 3: Show it on the page of a film
The same button.
`;
const DARK_PLAN = PLAN.replace("Save the choice", "Choose the colours").replace("the list", "the covers");

const SORTING = `Can I turn your old ratings into stars?

143 old films are rated 1 to 10, the other 69 have 1 to 5 stars. Sorted together, an old 6 would beat a new 5 stars.

1. Turn them all into stars (recommended)
   Changes 143 saved films. I add a way to undo it.
   Example: Night Ferry, now 7 of 10, gets 3.5 stars.
2. Only convert while sorting
   Changes nothing saved. The list keeps both kinds.
3. Leave old films out of the sort
   Changes nothing saved. 143 films go to the end.`;

const TITLES: Record<string, string> = {
  "sort-by-rating": "Sort films by rating",
  "csv-import": "Import from the old CSV format",
  "yearly-overview": "Films seen each year",
  "readable-dates": "Readable dates",
  "star-filter": "Show only films with 4 stars or more",
  "films-by-director": "Group films by director",
  "film-notes": "Notes on each film",
  "film-tags": "Tags for films",
  "offline-mode": "Work without a connection",
  "dark-covers": "Darker covers at night",
  "faster-search": "Faster search",
  "watch-later": "A list of films to watch later",
  "film-posters": "Film posters",
  "export-to-pdf": "Export the list to PDF",
  "shopping-list": "Shopping list",
  "shopping-list-2": "Shopping list",
  // Too long, so the page shows the name.
  "bigger-letters": "Make the letters bigger ".repeat(5).trim(),
};

async function main() {
  const app = join(REPO, "app");
  // Before anything is made in node_modules: `lazyass app` takes that folder for an install.
  if (!existsSync(join(app, "node_modules", "react")))
    fail(`The page needs its packages first. Install them with: bun install --cwd "${app}"`);
  mkdirSync(ALL, { recursive: true });
  // One that its own remover deletes right now can't be opened anymore.
  for (const old of readdirSync(ALL)) await remove(join(ALL, old), 0).catch(() => undefined);
  const dir = mkdtempSync(join(ALL, "run-"));
  const held = lockFile(join(dir, "lock.db"), 0);
  process.on("exit", () => held?.close());
  // It waits for the lock, so it cleans up however this ends. Started by a process that ends at once, it is no part of
  // the tree of processes that is stopped with this one.
  const code = `Bun.spawn(${JSON.stringify([process.execPath, import.meta.path, "--remove", dir])}, { cwd: ${JSON.stringify(REPO)}, detached: true, stdio: ["ignore", "ignore", "ignore"], windowsHide: true }).unref(); process.exit(0)`;
  Bun.spawnSync([process.execPath, "-e", code], { windowsHide: true });

  for (const name of ["TMPDIR", "TEMP", "TMP"]) process.env[name] = dir; // for `world`, and for all that it starts
  const w = world({
    config: { ...CONFIG, copy: [".env"], level: "strong", verify: { map: ".lazyass/map", start: "bun dev" } },
    files: {
      ".lazyass/map/README.md": "The screens.\n",
      ".lazyass/map/list.md": "---\ncovers: list.ts\n---\nThe list.\n",
      "list.ts": "export const films = [];\n",
    },
  });
  const [films, pantry] = [join(w.root, "films"), join(w.root, "pantry")];
  renameSync(w.project, films);
  mkdirSync(w.project); // where the commands run
  write(films, { ".env": "MADE_UP=1\n" });
  sh(w.root, "git", "clone", "-q", "--bare", w.origin, join(w.root, "pantry.git"));
  sh(w.root, "git", "clone", "-q", join(w.root, "pantry.git"), pantry);
  for (const [key, value] of [
    ["user.name", "test"],
    ["user.email", "test@example.invalid"],
    ["commit.gpgsign", "false"],
  ])
    sh(pantry, "git", "config", key!, value!);
  // Not connected to GitHub, so nothing can start there.
  write(join(w.root, "walks"), { ".lazyass/config.toml": toml(CONFIG) });
  sh(w.root, "git", "init", "-q", join(w.root, "walks"));

  w.env.LAZYASS_FAKE = join(import.meta.dir, "agent.ts");
  process.env.LAZYASS_HOME = w.home; // for `load`
  write(w.home, { "config.toml": "features = 20\n" });
  write(w.scenario, {
    "scenario.json": JSON.stringify({ visible: false }),
    "gh-recreate": "",
    "pr.json": JSON.stringify({ state: "OPEN", headRefOid: "0".repeat(40) }),
  });

  let number = 0;
  let starting: Promise<unknown> = Promise.resolve();
  /** Starts a thread with agents of its own. Its title is in `TITLES`. */
  async function start(name: string, request: string, agents: object, cwd = films) {
    const thread = w.own(name, { ...agents, title: TITLES[name] });
    const scenario = join(w.root, `scenario-${name}`);
    write(scenario, { "gh-number": String(++number) });
    // One after the other: git can fail when two worktrees of a project are made at the same moment.
    const begun = starting.then(() => w.cli(["start", "--name", name, request], { cwd, env: { SCENARIO: scenario } }));
    starting = begun;
    const { code, err } = await begun;
    if (code !== 0) throw new Error(err);
    return thread;
  }
  async function is(name: string, status: State["status"]) {
    const ended = () => ["done", "stuck", "waiting"].find((s) => s === load(name)?.status);
    const now = await until(ended, 120_000);
    if (now !== status) throw new Error(`${name} is not ${status} but ${JSON.stringify(load(name), null, 2)}`);
  }
  /** Changes what a thread that no longer runs says about itself. */
  function tell(name: string, change: Partial<State>) {
    const file = join(w.home, "features", name, "state.json");
    writeFileSync(file, JSON.stringify({ ...(JSON.parse(readFileSync(file, "utf8")) as State), ...change }));
  }
  /** What the stub says about its pull request. */
  function onGitHub(name: string, state: "OPEN" | "MERGED" | "CLOSED", commit = "HEAD") {
    const head = sh(join(w.home, "worktrees", name), "git", "rev-parse", commit);
    const answer = {
      state,
      headRefOid: head,
      baseRefName: "main",
      mergeCommit: null,
      mergedAt: "2026-01-02T10:00:00Z",
    };
    const file = `pr-${load(name)?.prUrl?.split("/").at(-1)}.json`;
    // For the page, and for a run that was started here.
    for (const scenario of [w.scenario, join(w.root, `scenario-${name}`)])
      write(scenario, { [file]: JSON.stringify(answer) });
  }
  const task = (file: string, gate?: string) => ({ gate, write: { [file]: "done" }, commit: true });
  const parts = [task("feature.txt"), task("list.ts", "g"), task("film.ts")];

  const planned = { dispatch: ["feature"], build: parts };
  await Promise.all([
    (async () => {
      const goal = "Dates are written out everywhere";
      const build = parts.map((part) => ({ ...part, gate: undefined }));
      await start("readable-dates", "The dates are hard to read, can you write them out?", {
        ...planned,
        build,
        plan: [PLAN],
      });
      await is("readable-dates", "done");
      const tried = "- Opened the list: it says 3 November.\n- Opened a film.";
      const spec = load("readable-dates")!
        .spec!.replace("## Assumptions\nNone", "## Assumptions\n- The year only shows when it isn't this year.")
        .replace("feature.txt says done", "The list shows 3 November, not 03/11\n- [ ] So does the page of a film")
        .replace("Nothing else", "Dates in the export stay as they are.")
        .replace("It works as you asked", goal);
      tell("readable-dates", {
        spec,
        app: { sha: "1", passed: true, report: { tried, broken: "None", untested: "None" } },
      });
      const shots = join(w.home, "features", "readable-dates", "screenshots");
      mkdirSync(shots, { recursive: true });
      writeFileSync(join(shots, "film-list.png"), picture(390, 844, [109, 74, 255]));
      writeFileSync(join(shots, "film-page.png"), picture(390, 844, [20, 140, 90]));
      onGitHub("readable-dates", "OPEN");
    })(),
    (async () => {
      await start("faster-search", "Search feels slow, can you fix it?", { goal: "Search answers at once" });
      await is("faster-search", "done");
      onGitHub("faster-search", "MERGED");
    })(),
    (async () => {
      await start("film-posters", "Show the poster of each film.", { goal: "Each film shows its poster" });
      await is("film-posters", "done");
      onGitHub("film-posters", "CLOSED");
    })(),
    (async () => {
      const build = [task("feature.txt"), task("count.txt", "g")];
      const thread = await start("watch-later", "I want a list of films to watch later.", {
        build,
        goal: "Films can go on a list for later",
      });
      await is("watch-later", "done");
      await thread.run("steer", "watch-later", "Show how many there are, too.");
      await thread.atGate();
      onGitHub("watch-later", "MERGED", "HEAD~"); // while the change is built, without its commit
      thread.go();
      await is("watch-later", "stuck");
    })(),
    (async () => {
      const half = { write: { "feature.txt": "half" }, commit: true };
      await start("csv-import", "Import from CSV should also take the old format.", {
        build: [half, half, half, half],
      });
      await is("csv-import", "stuck");
      onGitHub("csv-import", "OPEN");
    })(),
    (async () => {
      // The scripted agent throws, once.
      await start("bigger-letters", "Make the letters bigger.", { build: [{ delete: ["missing.txt"] }] });
      await is("bigger-letters", "stuck");
    })(),
    (async () => {
      const thread = await start("export-to-pdf", "Export my list to PDF.", { build: [{ gate: "g" }] });
      await thread.atGate();
      await thread.run("cancel", "export-to-pdf");
    })(),
    (async () => {
      const thread = await start("dark-covers", "Make the covers darker at night.", { ...planned, plan: [DARK_PLAN] });
      await thread.atGate();
      await thread.run("pause", "dark-covers", "--now");
    })(),
    (async () => {
      const thread = await start("yearly-overview", "Show how many films I saw each year.", { build: [{ gate: "g" }] });
      await thread.atGate();
      await killTree(load("yearly-overview")!.pid!);
    })(),
    (async () => {
      // Paused, with a message that was answered since.
      const thread = await start("films-by-year", "Group my films by year.", {
        build: [{ gate: "g" }],
        reply: ["answer: By the year they came out."],
      });
      await thread.atGate();
      await thread.run("pause", "films-by-year", "--now");
      await thread.run("steer", "films-by-year", "Which year do you mean?");
      await until(() => load("films-by-year")?.messages?.length);
    })(),
    (async () => {
      // A change that stops the step, and is built.
      const agents = { build: [{ gate: "g" }, task("feature.txt")], reply: ["stop: Export as a table"] };
      const thread = await start("films-export", "Export my films.", agents);
      await thread.atGate();
      await thread.run("steer", "films-export", "No, as a table instead.");
      await is("films-export", "done");
      onGitHub("films-export", "OPEN");
    })(),
    (async () => {
      const agents = { dispatch: ["question"], question: SORTING };
      await start("sort-by-rating", "Let me sort films by rating.", agents);
      await is("sort-by-rating", "waiting");
    })(),
    (async () => {
      const question = "Should things you bought leave the list by themselves? Recommended: yes";
      const agents = { dispatch: ["question"], question };
      await start("shopping-list", "Put what runs out on a shopping list.", agents, pantry);
      await is("shopping-list", "waiting");
    })(),
    (async () => {
      const goal = "The shopping list can be sorted by shop";
      await start("shopping-list-2", "Sort the shopping list by shop.", { goal }, pantry);
      await is("shopping-list-2", "done");
      onGitHub("shopping-list-2", "OPEN");
    })(),
    // These six hold the six places.
    (async () => {
      // A question back while the work goes on.
      const agents = { ...planned, build: [{ gate: "q" }], reply: [`question: ${SORTING}`] };
      const thread = await start("films-by-director", "Group my films by director.", agents);
      await thread.atGate("q");
      await thread.run("steer", "films-by-director", "What about the old ratings?");
      await until(() => load("films-by-director")?.question);
    })(),
    (async () => {
      // A message that the Dispatcher fails at, next to work that goes on.
      const agents = { ...planned, build: [{ gate: "q" }], reply: ["Sure!", "Sure!"] };
      const thread = await start("film-tags", "Let me tag films.", agents);
      await thread.atGate("q");
      await thread.run("steer", "film-tags", "Add a colour to each.");
      await until(() => load("film-tags")?.unread);
    })(),
    (async () => {
      // A message that a usage limit holds up, next to work that goes on.
      const agents = { ...planned, build: [{ gate: "q" }], reply: [{ limit: 5 * HOURS }] };
      const thread = await start("film-notes", "Let me write a note on each film.", agents);
      await thread.atGate("q");
      await thread.run("steer", "film-notes", "Keep them short.");
      await until(() => load("film-notes")?.readsAt);
    })(),
    (async () => {
      const request = "Let me see only the films with 4 stars or more.";
      // With the live line, on a path that is long.
      const long = `src/${"films-with-many-stars/".repeat(4)}list.ts`;
      const build = [parts[0], { ...parts[1], tools: [{ kind: "change", path: long }] }, parts[2]];
      await (await start("star-filter", request, { ...planned, build, plan: [PLAN, PLAN, PLAN] })).atGate();
    })(),
    (async () => {
      const agents = { dispatch: [{ gate: "g", kind: "ok" }] };
      await (await start("person-page", "Give every actor a page.", agents)).atGate();
    })(),
    (async () => {
      await start("offline-mode", "Make it work without a connection.", { build: [{ limit: 5 * HOURS }] });
      await until(() => {
        const s = load("offline-mode");
        return s?.status === "running" && s.limitUntil;
      });
    })(),
  ]);
  write(w.home, { "config.toml": "features = 6\n" });
  await start("share-a-list", "Let me share my list with a friend.", {});

  // An agent that stands still would never read a message or see a pause. It goes on a moment after one comes.
  // And each thread that is started from the page gets a pull request of its own at the stub.
  const nextNumber = () => write(w.scenario, { "gh-number": String(++number) });
  nextNumber();
  const watch = setInterval(() => {
    if (readdirSync(join(w.home, "features")).some((name) => load(name)?.prUrl?.endsWith(`/${number}`))) nextNumber();
    for (const name of ["star-filter", "person-page"]) {
      const s = load(name);
      if (s?.status === "running" && (existsSync(pauseFile(name)) || pending(s).length))
        setTimeout(() => write(join(w.root, `scenario-${name}`), { "go-g": "" }), 5000);
    }
  }, 1000);
  process.on("exit", () => clearInterval(watch));

  console.log(`ready ${open(await startServer(join(w.root, "lazyass"), w.env))}`);
}

const [flag, dir] = process.argv.slice(2);
if (flag === "--remove" && dir && basename(dir).startsWith("run-")) await remove(dir, 2 ** 31 - 1);
else if (flag === "--serve" && dir) await serve(dir);
else await main();
