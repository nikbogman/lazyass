// The Verifier's step: start the app, let the agent try the change in a browser, and say what came of it.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import type { Mcp } from "../agents/adapter.ts";
import { produce } from "../agents/agents.ts";
import { blocks, requestPart, said, specPart, tail } from "../agents/prompt.ts";
import { AGENTS } from "../agents/roles.ts";
import { discardNoise, headOf } from "../branch.ts";
import { messageOf } from "../errors.ts";
import { featureDir, ROOT, screenshotDir, worktreeDir } from "../paths.ts";
import { between } from "../run/steer.ts";
import { type Finding, log, type State, update } from "../state.ts";
import { findBrowser, type Options, TOOLS } from "./browser.ts";

const START_TIMEOUT = 3 * 60_000;
/** The finding for an app that did not start. The Verifier numbers from V1. */
const NO_START = "V0";

/** What the Planner or the Explorer said about seeing the change. */
const visibility = (s: State) =>
  s.recipe === "feature" ? s.plan?.visible : s.recipe === "bugfix" ? s.cause?.visible : undefined;

/** More for the Builder that fixes what was found in the app. */
export function appHelp(s: State, blocking: Finding[]): string | undefined {
  if (!blocking.some((f) => f.id.startsWith("V"))) return;
  return blocks(
    "## Found in the running app\nThe V findings come from trying the app. For an (app) finding, fix the code; don't change the map to match what is broken. For a (map) finding, correct the map file.",
    s.config.verify &&
      blocking.some((f) => f.id === NO_START) &&
      `The app did not start with \`${s.config.verify.start}\`. It said (don't copy this into your notes):\n${s.appFailure}`,
  );
}

export const browserMcp = (o: Options): Mcp => ({
  name: "browser",
  command: [process.execPath, join(ROOT, "src", "app-checks", "browser.ts"), JSON.stringify(o)],
  tools: TOOLS.map((t) => t.name),
});

export function removeProfile(profile: string) {
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch {
    // Still held: the next check removes it.
  }
}

/** Starts `verify.start` in `cwd`, its output in `file`, and waits for its ready line. */
export async function startApp(
  cwd: string,
  file: string,
  command: string,
): Promise<{ stop: () => Promise<unknown> } & ({ url: string } | { failure: string })> {
  rmSync(file, { force: true });
  // Detached, so that it outlives us for the moment it needs to stop the app.
  const holder = Bun.spawn([process.execPath, join(ROOT, "src", "app-checks", "keep-app.ts"), file, command], {
    cwd,
    detached: true,
    stdio: ["pipe", "ignore", "ignore"],
    windowsHide: true,
  });
  let exited = false;
  const gone = holder.exited.then(() => (exited = true));
  const stop = () => {
    void holder.stdin.end();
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

/** Adds what blocks to `review`, the last one. */
export async function verify(s: State, review: Finding[]) {
  const config = s.config.verify;
  const visible = visibility(s);
  if (!config || !visible?.yes || (s.app?.passed && s.app.sha === (await headOf(s)))) return;
  await between(s);
  const sha = await headOf(s);
  const skip = (notChecked: string) => {
    update(s, { app: { sha, passed: true, notChecked } });
  };
  if (!existsSync(join(worktreeDir(s.name), config.map, "README.md")))
    return skip(`there is no feature map (${config.map}/README.md)`);
  try {
    findBrowser();
  } catch (e) {
    log(s.name, { error: messageOf(e) });
    return skip("no browser is installed");
  }

  const shots = screenshotDir(s.name);
  const profile = join(featureDir(s.name), "browser");
  rmSync(shots, { recursive: true, force: true });
  update(s, { phase: "app", appFailure: undefined });
  const app = await startApp(worktreeDir(s.name), join(featureDir(s.name), "app.log"), config.start);
  try {
    if ("failure" in app) {
      s.appFailure = app.failure;
      review.push({
        id: NO_START,
        blocking: true,
        title: "(app) The app does not start",
        body: "The project's start command did not report the app ready.",
      });
      s.app = { sha, passed: false, notChecked: "the app did not start" };
    } else {
      update(s, { phase: "verify" });
      const earlier = [
        ...new Map(
          s.reviews
            .flat()
            .filter((f) => f.id.startsWith("V") && f.id !== NO_START)
            .map((f) => [f.id, f]),
        ).values(),
      ];
      const prompt = blocks(
        requestPart(s),
        said(s),
        specPart(s),
        `## Feature map\n\`${config.map}/\`, starting at \`${config.map}/README.md\`.`,
        `## What to look at\n${visible.why}`,
        "## The change\n`.lazyass/diff.patch` is the whole diff, to know what this change touches.",
        earlier.length &&
          `## Findings of earlier checks\n${earlier.map((f) => `${f.id} ${f.title}\n${f.body}`).join("\n\n")}`,
      );
      const mcp = browserMcp({ url: app.url, hosts: config.hosts, shots, profile });
      const out = await produce(s, AGENTS.verifier, prompt, { mcp });
      if ("notChecked" in out) skip(out.notChecked);
      else {
        const { findings, tried, broken, untested } = out;
        review.push(...findings);
        s.app = { sha, passed: !findings.length, report: { tried, broken, untested } };
      }
    }
  } finally {
    await app.stop();
    removeProfile(profile);
    await discardNoise(s); // what the app wrote is never committed
  }
  update(s, { phase: "review" });
}

/** For the pull request. Never the app's output, and no paths. */
export async function appSection(s: State): Promise<string> {
  const sha = await headOf(s);
  const app = s.app?.sha === sha ? s.app : undefined;
  if (app && "report" in app) {
    const { report } = app;
    return `## Checked in the app\n### Tried\n${report.tried}\n\n### Already broken before this change\n${report.broken}\n\n### Not tested\n${report.untested}`;
  }
  const visible = visibility(s);
  const why = !s.config.verify
    ? "the project has no feature map"
    : s.recipe === "quick"
      ? "quick changes are not checked"
      : s.recipe === "cleanup"
        ? "cleanups are not checked, because behaviour must not change"
        : visible && !visible.yes
          ? `the change can't be seen in the app: ${visible.why}`
          : !s.app
            ? "the work stopped before it could be checked"
            : !app
              ? "the code changed after the last check"
              : app.notChecked;
  return `## Not checked in the app\n${why}`;
}
