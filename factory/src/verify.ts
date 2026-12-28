// The Verifier's step: start the app, let the agent try the change in a browser, and say what came of it.
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import type { Mcp } from "./adapter.ts";
import { produce, ROOT, tail, writerOf } from "./agents.ts";
import { findBrowser, type Options, TOOLS } from "./browser.ts";
import { branchOf, discardNoise } from "./git.ts";
import { parseVerified } from "./parse.ts";
import { featureDir, type Finding, log, save, type State, worktreeDir } from "./state.ts";
import { between, said } from "./steer.ts";

const START_TIMEOUT = 3 * 60_000;
/** The finding for an app that did not start. The Verifier numbers from V1. */
const NO_START = "V0";

export const screenshotDir = (name: string) => join(featureDir(name), "screenshots");

export const hasScreenshots = (name: string) =>
  existsSync(screenshotDir(name)) && readdirSync(screenshotDir(name)).length > 0;

const head = (s: State) =>
  Bun.spawnSync(["git", "rev-parse", `refs/heads/${branchOf(s.name)}`], { cwd: worktreeDir(s.name), windowsHide: true })
    .stdout.toString()
    .trim();

/** What the Planner or the Explorer said about seeing the change. */
const visibility = (s: State) =>
  s.recipe === "feature" ? s.plan?.visible : s.recipe === "bugfix" ? s.cause?.visible : undefined;

export const verifierPermissions = (s: State) => {
  const p = writerOf(s, "verified.md");
  // Like the Reviewer: it judges the app, not what the Builders said about it.
  return { ...p, deny: [...p.deny, "Read(./.lazyass/progress.md)"] };
};

/** Asked of the Planner and the Explorer, only for a project that can be checked. */
export const visibleAsk = (s: State, where: string) =>
  s.config.verify &&
  `## Can the change be seen in the app?\nThe running app of this project can be checked in a browser. Add one more section, ${where}:\n\n## Visible\nyes: <what to look at, and where>\n\nor, when nothing a user can see changes:\n\n## Visible\nno: <why>\n\nIt is one line, and it may appear in the pull request: don't quote the user.`;

/** For Builders and the Reviewer of a project with a map. */
export const mapNote = (s: State, forReviewer = false) =>
  s.config.verify &&
  `## Feature map\n\`${s.config.verify.map}/\` describes the app's screens, one file per feature. ` +
    (forReviewer
      ? "A change to a screen needs its map file updated to match. A missing or wrong update is blocking."
      : "If you change a screen, update its map file in the same work. Never describe broken behaviour as if it were meant.");

/** More for the Builder that fixes what was found in the app. */
export function appHelp(s: State, blocking: Finding[]): string | undefined {
  if (!blocking.some((f) => f.id.startsWith("V"))) return;
  return [
    "## Found in the running app\nThe V findings come from trying the app. For an (app) finding, fix the code; don't change the map to match what is broken. For a (map) finding, correct the map file.",
    blocking.some((f) => f.id === NO_START) &&
      `The app did not start with \`${s.config.verify!.start}\`. It said (don't copy this into your notes):\n${s.appFailure}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export const browserMcp = (o: Options): Mcp => ({
  name: "browser",
  command: [process.execPath, join(ROOT, "src", "browser.ts"), JSON.stringify(o)],
  tools: TOOLS.map((t) => t.name),
});

export function removeProfile(profile: string) {
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch {} // still held: the next check removes it
}

/** Starts `verify.start` in `cwd`, its output in `file`, and waits for its ready line. */
export async function startApp(
  cwd: string,
  file: string,
  command: string,
): Promise<{ stop: () => Promise<unknown> } & ({ url: string } | { failure: string })> {
  rmSync(file, { force: true });
  // Detached, so that it outlives us for the moment it needs to stop the app.
  const holder = spawn(process.execPath, [join(ROOT, "src", "app.ts"), file, command], {
    cwd,
    detached: true,
    stdio: ["pipe", "ignore", "ignore"],
    windowsHide: true,
  });
  let exited = false;
  const gone = new Promise<void>((done) => {
    const end = () => ((exited = true), done());
    holder.on("exit", end).on("error", end);
  });
  const stop = () => {
    holder.stdin!.end();
    return gone;
  };
  const end = Date.now() + START_TIMEOUT;
  for (;;) {
    const over = exited; // read before the log, so a last line isn't missed
    const out = existsSync(file) ? readFileSync(file, "utf8") : "";
    const line = /^ready (\S+)[ \t]*\r?\n/m.exec(out)?.[1];
    const url = /^http:\/\/127\.0\.0\.1:\d{1,5}\/?$/.exec(line ?? "")?.[0];
    if (url && URL.canParse(url) && !over) return { stop, url };
    const why =
      line && !url
        ? `It printed "ready ${line}": only http://127.0.0.1:<port> is accepted.`
        : over
          ? "It ended before the app was ready."
          : Date.now() > end
            ? `No "ready http://127.0.0.1:<port>" line within ${START_TIMEOUT / 1000}s.`
            : undefined;
    if (why) return { stop, failure: `${why}\n${tail(out.trim())}` };
    await Bun.sleep(100);
  }
}

/** Adds what blocks to the last review. False: the feature has ended. */
export async function verify(s: State): Promise<boolean> {
  const config = s.config.verify;
  const visible = visibility(s);
  if (!config || !visible?.yes || (s.app?.passed && s.app.sha === head(s))) return true;
  await between(s);
  const sha = head(s);
  const skip = (notChecked: string) => {
    s.app = { sha, passed: true, notChecked };
    save(s);
    return true;
  };
  if (!existsSync(join(worktreeDir(s.name), config.map, "README.md")))
    return skip(`there is no feature map (${config.map}/README.md)`);
  try {
    findBrowser();
  } catch (e: any) {
    log(s.name, { error: e.message });
    return skip("no browser is installed");
  }

  const shots = screenshotDir(s.name);
  const profile = join(featureDir(s.name), "browser");
  rmSync(shots, { recursive: true, force: true });
  s.phase = "app";
  s.appFailure = undefined;
  save(s);
  const app = await startApp(worktreeDir(s.name), join(featureDir(s.name), "app.log"), config.start);
  try {
    if ("failure" in app) {
      s.appFailure = app.failure;
      s.reviews.at(-1)!.push({
        id: NO_START,
        blocking: true,
        title: "(app) The app does not start",
        body: "The project's start command did not report the app ready.",
      });
      s.app = { sha, passed: false, notChecked: "the app did not start" };
    } else {
      s.phase = "verify";
      save(s);
      const earlier = [
        ...new Map(
          s.reviews
            .flat()
            .filter((f) => f.id.startsWith("V") && f.id !== NO_START)
            .map((f) => [f.id, f]),
        ).values(),
      ];
      const prompt = [
        `## Request (the user's exact words)\n${s.request}`,
        said(s),
        `## Spec\n${s.spec}`,
        `## Feature map\n\`${config.map}/\`, starting at \`${config.map}/README.md\`.`,
        `## What to look at\n${visible.why}`,
        "## The change\n`.lazyass/diff.patch` is the whole diff, to know what this change touches.",
        earlier.length &&
          `## Findings of earlier checks\n${earlier.map((f) => `${f.id} ${f.title}\n${f.body}`).join("\n\n")}`,
      ]
        .filter(Boolean)
        .join("\n\n");
      const out = await produce(
        s,
        "verifier",
        "verified.md",
        (text) => {
          const parsed = parseVerified(text);
          if ("error" in parsed || "notChecked" in parsed || parsed.findings.length || hasScreenshots(s.name))
            return parsed;
          return { error: "Take at least one screenshot of the result." };
        },
        prompt,
        verifierPermissions(s),
        {
          mcp: browserMcp({ url: app.url, hosts: config.hosts, shots, profile }),
          // Not the change's fault.
          failed: (why) => ({ notChecked: why }),
        },
      );
      if (!out) return false;
      if ("notChecked" in out) skip(out.notChecked);
      else {
        const { findings, tried, broken, untested } = out;
        s.reviews.at(-1)!.push(...findings);
        s.app = { sha, passed: !findings.length, report: { tried, broken, untested } };
      }
    }
  } finally {
    await app.stop();
    removeProfile(profile);
    await discardNoise(s); // what the app wrote is never committed
  }
  s.phase = "review";
  save(s);
  return true;
}

/** For the pull request. Never the app's output, and no paths. */
export function appSection(s: State): string {
  const sha = head(s);
  const report = s.app?.sha === sha ? s.app.report : undefined;
  if (report)
    return `## Checked in the app\n### Tried\n${report.tried}\n\n### Already broken before this change\n${report.broken}\n\n### Not tested\n${report.untested}`;
  const visible = visibility(s);
  const why = !s.config.verify
    ? "the project has no feature map"
    : s.recipe === "quick"
      ? "quick changes are not checked"
      : visible && !visible.yes
        ? `the change can't be seen in the app: ${visible.why}`
        : !s.app
          ? "the work stopped before it could be checked"
          : s.app.sha !== sha
            ? "the code changed after the last check"
            : s.app.notChecked;
  return `## Not checked in the app\n${why}`;
}
