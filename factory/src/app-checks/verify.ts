// The Verifier's step: start the app, let the agent try the change in a browser, and say what came of it.
import { rmSync } from "node:fs";
import { join } from "node:path";

import { produce } from "../agents/agents.ts";
import { asked, blocks } from "../agents/prompt.ts";
import { AGENTS } from "../agents/roles.ts";
import { discardNoise, headOf } from "../branch.ts";
import type { VerifyConfig } from "../config.ts";
import { messageOf } from "../errors.ts";
import { featureDir, screenshotDir, worktreeDir } from "../paths.ts";
import { stoppable } from "../run/end.ts";
import { between } from "../run/steer.ts";
import { earlier, type Finding, log, type State, update } from "../state.ts";
import { findBrowser } from "./chromium.ts";
import { hasMap, mapIn } from "./map.ts";
import { browserMcp, removeProfile, startApp } from "./start-app.ts";

/** The finding for an app that did not start. The Verifier numbers from V1. */
const NO_START = "V0";

const profileOf = (s: State) => join(featureDir(s.name), "browser");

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

/** Lets the Verifier try the change in the app that runs at `url`. Returns what blocks. */
async function tryChange(
  s: State,
  sha: string,
  url: string,
  { map, hosts }: VerifyConfig,
  look: string,
): Promise<Finding[]> {
  update(s, { phase: "verify" });
  const found = earlier(s, (f) => f.id.startsWith("V") && f.id !== NO_START);
  const prompt = blocks(
    asked(s, true),
    `## Feature map\n\`${map}/\`, starting at \`${map}/README.md\`.`,
    `## What to look at\n${look}`,
    "## The change\n`.lazyass/diff.patch` is the whole diff, to know what this change touches.",
    found.length && `## Findings of earlier checks\n${found.map((f) => `${f.id} ${f.title}\n${f.body}`).join("\n\n")}`,
  );
  const mcp = browserMcp({ url, hosts, shots: screenshotDir(s.name), profile: profileOf(s) });
  const out = await produce(s, AGENTS.verifier, prompt, { mcp });
  if ("notChecked" in out) {
    update(s, { app: { sha, passed: true, notChecked: out.notChecked } });
    return [];
  }
  const { findings, tried, broken, untested } = out;
  s.app = { sha, passed: !findings.length, report: { tried, broken, untested } };
  return findings;
}

/** Why the change can't be tried at all, if it can't. */
function cannotCheck(s: State, map: string): string | undefined {
  if (!hasMap(worktreeDir(s.name), map)) return `there is no feature map (${map}/README.md)`;
  try {
    findBrowser();
  } catch (e) {
    log(s.name, { error: messageOf(e) });
    return "no browser is installed";
  }
}

/** Adds what blocks to `review`, the last one. */
export async function verify(s: State, review: Finding[]) {
  const map = mapIn(s);
  const config = map && s.config.verify && { ...s.config.verify, map };
  const visible = visibility(s);
  if (!config || !visible?.yes || (s.app?.passed && s.app.sha === (await headOf(s)))) return;
  await between(s);
  const sha = await headOf(s);
  const notChecked = cannotCheck(s, config.map);
  if (notChecked) return update(s, { app: { sha, passed: true, notChecked, before: s.app?.before } });

  rmSync(screenshotDir(s.name), { recursive: true, force: true });
  update(s, { phase: "app", appFailure: undefined, app: undefined });
  let app: Awaited<ReturnType<typeof startApp>> | undefined;
  try {
    // Stopped while it starts, it ends here like any step: that is no failure of the app.
    await stoppable(s, async (signal) => {
      app = await startApp(worktreeDir(s.name), join(featureDir(s.name), "app.log"), config.start, signal);
    });
    if ("failure" in app!) {
      s.appFailure = app.failure;
      review.push({
        id: NO_START,
        blocking: true,
        title: "(app) The app does not start",
        body: "The project's start command did not report the app ready.",
      });
      s.app = { sha, passed: false, notChecked: "the app did not start" };
    } else review.push(...(await tryChange(s, sha, app!.url, config, visible.why)));
  } finally {
    await app?.stop();
    removeProfile(profileOf(s));
    await discardNoise(s); // what the app wrote is never committed
  }
  update(s, { phase: "review" });
}

/** `app`: the last check, if it was of the code as it is now. */
function whyNotChecked(s: State, app: State["app"]): string {
  if (!s.config.verify) return "the project has no feature map";
  if (s.recipe === "quick") return "quick changes are not checked";
  if (s.recipe === "cleanup") return "cleanups are not checked, because behaviour must not change";
  const visible = visibility(s);
  if (visible && !visible.yes) return `the change can't be seen in the app: ${visible.why}`;
  if (!s.app) return "the work stopped before it could be checked";
  return app && "notChecked" in app ? app.notChecked : "the code changed after the last check";
}

/** For the pull request. Never the app's output, and no paths. */
export async function appSection(s: State): Promise<string> {
  const sha = await headOf(s);
  const app = s.app?.sha === sha ? s.app : undefined;
  if (app && "report" in app) {
    const { report } = app;
    return `## Checked in the app\n### Tried\n${report.tried}\n\n### Already broken before this change\n${report.broken}\n\n### Not tested\n${report.untested}`;
  }
  return `## Not checked in the app\n${whyNotChecked(s, app)}`;
}
