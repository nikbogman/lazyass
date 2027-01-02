// A message to a finished or stuck feature: it goes on, on the same branch and in the same pull request.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { lockFile } from "../src/lock.ts";
import { killTree } from "../src/process.ts";
import { PLAN } from "./fake.ts";
import { cleanup, CONFIG, sh, until, world, write } from "./helpers.ts";

setDefaultTimeout(180_000);
afterAll(cleanup);

type World = ReturnType<typeof world>;
const commit = (files: Record<string, string>) => ({ write: files, commit: true });
const done = commit({ "feature.txt": "done" });
const stars = commit({ "stars.txt": "x" });
const bad = commit({ "feature.txt": "bad" });
const URL = "https://github.example/pr/1";

const out = async (w: World, ...args: string[]) => (await w.cli(args)).out;
const wait = (w: World) => out(w, "status", "feat", "--wait");
const steer = (w: World, words = "add stars") => out(w, "steer", "feat", words);
const refused = async (w: World) => {
  const before = state(w);
  const { code, err } = await w.cli(["steer", "feat", "add stars"]);
  expect(code).toBe(1);
  // Nothing was saved.
  expect(state(w)).toEqual(before);
  expect(existsSync(join(w.home, "features", "feat", "messages"))).toBe(false);
  return err;
};
const state = (w: World) => w.state();
const remote = (w: World) => sh(w.origin, "git", "rev-parse", "lazyass/feat");
const local = (w: World) => sh(w.project, "git", "rev-parse", "lazyass/feat");
const onGitHub = (w: World, state: string, headRefOid = remote(w)) =>
  write(w.scenario, { "pr.json": JSON.stringify({ state, headRefOid }) });
const agents = (w: World) =>
  w.calls().map((c) => (c.permissions.allow.includes("Edit(./.lazyass/reply.md)") ? "reply" : c.agent));
const asked = (w: World, what: string) => w.gh().filter((c) => c.args[1] === what);
/** What changed on GitHub since `from` calls, in order. */
const did = (w: World, from = 0) =>
  w
    .gh()
    .slice(from)
    .filter((c) => c.args[1] !== "view")
    .map((c) => (c.args.includes("--undo") ? "draft" : c.args[1]));
const kill = async (w: World) => {
  await killTree(state(w).pid);
  await until(async () => (await out(w, "status", "feat")).includes("dead"));
};

async function finished(scenario: object = {}, more: Parameters<typeof world>[0] = {}) {
  const w = world({ scenario: { build: [done, stars], ...scenario }, ...more });
  expect(await w.feature()).toStartWith("[feat] done");
  return w;
}

/** The change is there, once, in the one pull request, which is ready. */
function built(w: World) {
  expect(state(w)).toMatchObject({ status: "done", prUrl: URL });
  expect(state(w).ended).toBeUndefined();
  expect(state(w).messages).toHaveLength(1);
  expect(w.files(w.origin, "lazyass/feat")).toContain("stars.txt");
  expect(sh(w.origin, "git", "log", "--format=%s", "main..lazyass/feat")).toBe(
    "work on stars.txt\nwork on feature.txt",
  );
  expect(asked(w, "create")).toHaveLength(1);
  expect(asked(w, "edit").at(-1).body).toContain("## Goal\nThe new way");
  expect(did(w).at(-1)).toBe("ready");
}

describe.concurrent("a change to finished work", () => {
  test("goes into the same pull request, which is ready again", async () => {
    const w = await finished({ build: [done, stars, commit({ "more.txt": "x" })] });
    expect(await steer(w)).toBe("[feat] message saved; continuing.");
    expect(await wait(w)).toStartWith(`[feat] done: ${URL}`);
    built(w);
    expect(did(w)).toEqual(["create", "edit", "ready"]);
    expect(state(w).messages[0]).toMatchObject({ reply: "Will do: the new way", goal: "Add the feature" });
    const { prompt } = w.calls().find((_, i) => agents(w)[i] === "reply");
    expect(prompt).toContain("## How it stands\nThe work is finished and its pull request is open.");
    expect(JSON.stringify(w.gh())).not.toContain("add stars");

    // And once more.
    await steer(w, "more");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(state(w).messages.map((m: any) => m.goal)).toEqual(["Add the feature", "The new way"]);
    expect(did(w)).toEqual(["create", "edit", "ready", "edit", "ready"]);
  });

  test("a plan gets tasks after those that are done, and fresh rounds", async () => {
    const plan3 = `${PLAN}\n## Task 3: Show stars\nWrite stars.txt.\n`;
    const w = await finished({
      dispatch: ["feature"],
      plan: [PLAN, plan3],
      build: [done, commit({ "part.txt": "x" }), stars],
    });
    await steer(w);
    expect(await wait(w)).toStartWith("[feat] done");
    expect(agents(w).slice(5)).toEqual(["reply", "planner", "builder", "reviewer"]);
    expect(state(w)).toMatchObject({ task: 3, roundsFrom: 1 });
    expect(w.files(w.origin, "lazyass/feat")).toContain("stars.txt");
  });

  test("a bug fix on top of finished work gets a plan that knows of that work", async () => {
    const spec =
      "## Request\nadd the feature\n\n## Recipe\nbugfix: it broke\n\n## Goal\nStars\n\n## Out of scope\nNone\n\n## Assumptions\nNone\n\n## Done when\n- [ ] x\n";
    const w = await finished({ reply: [`## Change\nWill do.\n\n${spec}`] });
    await steer(w);
    expect(await wait(w)).toStartWith("[feat] done");
    expect(state(w)).toMatchObject({ recipe: "feature", why: "feature: goes on from earlier work (bugfix: it broke)" });
    const plan = w.calls().find((c) => c.agent === "planner").prompt;
    expect(plan).toContain("### Files changed on the branch so far\nA\tfeature.txt");
  });

  test("waits for a place like an answer does", async () => {
    const w = await finished();
    write(w.home, { "config.toml": "features = 1" });
    const other = w.own("other", { build: [{ ...done, gate: "g" }] });
    await other.start();
    await other.atGate();
    expect(await steer(w)).toStartWith("[feat] message saved; queued:");
    expect(state(w)).toMatchObject({ status: "queued", ended: { status: "done" } });
    other.go();
    expect(await wait(w)).toStartWith("[feat] done");
    built(w);
  });

  test("that gets stuck makes it a draft before the push, and the next change makes it ready", async () => {
    const w = await finished({ build: [done, bad, bad, bad, commit({ "feature.txt": "done", "stars.txt": "x" })] });
    const old = remote(w);
    writeFileSync(join(w.scenario, "gh-gate"), "ready");
    await steer(w);
    await until(() => existsSync(join(w.scenario, "at-gh")), 150_000);
    expect(did(w)).toEqual(["create", "draft"]);
    expect(remote(w)).toBe(old);
    rmSync(join(w.scenario, "gh-gate"));
    expect(await wait(w)).toStartWith("[feat] stuck: Checks still fail after 3 attempts.");
    expect(did(w)).toEqual(["create", "draft", "edit", "draft"]);
    expect(asked(w, "edit")[0].body).toStartWith("## Stuck\nChecks still fail after 3 attempts.");
    expect(remote(w)).toBe(local(w));

    await steer(w, "try again");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(did(w).slice(4)).toEqual(["edit", "ready"]);
    expect(asked(w, "edit")[1].body).not.toContain("## Stuck");
    expect(asked(w, "create")).toHaveLength(1);
  });

  test("that touches a forbidden file is not pushed, and the pull request is no longer ready", async () => {
    const w = await finished({ build: [done, commit({ "secrets/key.txt": "x" })] });
    const old = remote(w);
    await steer(w);
    expect(await wait(w)).toStartWith("[feat] stuck: The Builder touched forbidden files");
    expect(remote(w)).toBe(old);
    expect(did(w)).toEqual(["create", "draft", "edit"]);
    // The reason in words of lazyass, above the text of what is there.
    const { body } = asked(w, "edit")[0];
    const text = asked(w, "create")[0].body;
    expect(body).toBe(
      `## Stuck\nThe last change is not in here. The Builder touched forbidden files. Nothing was pushed.\n\n${text}`,
    );
    expect(body).not.toContain("secrets");
    expect((await w.cli(["steer", "feat", "go on"])).err).toContain("forbidden files on its branch: secrets/key.txt");
  });

  test("that builds nothing is stuck, also when it is tried again; one that builds something is done", async () => {
    const w = await finished({ build: [done, { steps: [] }, { steps: [] }, stars] });
    const old = remote(w);
    for (const words of ["add stars", "try again"]) {
      await steer(w, words);
      expect(await wait(w)).toStartWith("[feat] stuck: The Builder changed nothing.");
      expect(remote(w)).toBe(old);
    }
    const { body } = asked(w, "edit")[1];
    expect(body).toStartWith(
      "## Stuck\nThe last change is not in here. The Builder changed nothing.\n\n## Goal\nAdd the feature",
    );
    await steer(w, "with stars.txt");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(asked(w, "edit")[2].body).not.toContain("## Stuck");
    expect(remote(w)).not.toBe(old);
  });

  test("that got stuck can be put back as it was", async () => {
    const w = await finished({ build: [done, bad, bad, bad, done] });
    await steer(w);
    expect(await wait(w)).toStartWith("[feat] stuck: Checks still fail");
    expect(sh(w.origin, "git", "show", "lazyass/feat:feature.txt")).toBe("bad");
    await steer(w, "put it back as it was");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(sh(w.origin, "git", "show", "lazyass/feat:feature.txt")).toBe("done");
    expect(did(w).at(-1)).toBe("ready");
  });

  test("that got stuck without any work still has to build something", async () => {
    const w = await finished({ build: [done, { steps: [], fail: "no" }, { steps: [] }] });
    await steer(w);
    expect(await wait(w)).toStartWith("[feat] stuck: The Builder failed");
    await steer(w, "try again");
    expect(await wait(w)).toStartWith("[feat] stuck: The Builder changed nothing.");
  });

  test("a plan whose new task builds nothing is stuck too", async () => {
    const plan3 = `${PLAN}\n## Task 3: Show stars\nWrite stars.txt.\n`;
    const build = [done, commit({ "part.txt": "x" }), { steps: [] }];
    const w = await finished({ dispatch: ["feature"], plan: [PLAN, plan3], build });
    await steer(w);
    expect(await wait(w)).toStartWith("[feat] stuck: The Builders changed nothing.");
  });

  test("stuck work may be done without a new commit", async () => {
    const check = `if (!require("node:fs").existsSync(process.env.SCENARIO + "/works")) process.exit(1);`;
    const w = world({
      files: { "check.ts": check },
      scenario: { build: [done, { steps: [] }, { steps: [] }, { steps: [] }] },
    });
    expect(await w.feature()).toStartWith("[feat] stuck: Checks still fail");
    write(w.scenario, { works: "" });
    await steer(w, "try again");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(did(w)).toEqual(["create", "edit", "ready"]);
  });
});

describe.concurrent("where GitHub has no drafts", () => {
  const READY = "Its pull request could not be made a draft and is still marked ready.";

  test("a change that gets stuck is published, the thread says that it is still ready, and goes on", async () => {
    const w = await finished({ build: [done, bad, bad, bad, stars, commit({ "feature.txt": "done" })] });
    write(w.scenario, { "gh-no-drafts": "" });
    await steer(w);
    expect(await wait(w)).toStartWith("[feat] stuck: Checks still fail after 3 attempts.");
    expect(state(w).reason).toEndWith(`\n${READY}`);
    expect(await out(w, "status", "feat")).toContain(READY);
    expect(asked(w, "edit")[0].body).toStartWith("## Stuck\nChecks still fail after 3 attempts.");
    expect(remote(w)).toBe(local(w));
    await steer(w, "try again");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(state(w).blocked).toBeUndefined();
    expect(asked(w, "create")).toHaveLength(1);
  });

  test("the same with nothing pushed", async () => {
    const w = await finished({ build: [done, { steps: [] }, stars] });
    write(w.scenario, { "gh-no-drafts": "" });
    await steer(w);
    expect(await wait(w)).toStartWith("[feat] stuck: The Builder changed nothing.");
    expect(state(w).reason).toEndWith(`\n${READY}`);
    expect(asked(w, "edit")[0].body).toStartWith("## Stuck\n");
    await steer(w, "try again");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(remote(w)).toBe(local(w));
  });

  test.each(["gh-fails", "gh-no-json"])("GitHub gives no answer (%s): it says only what is known", async (how) => {
    const w = await finished({ build: [done, { gate: "g", steps: [] }] });
    await steer(w);
    await w.atGate("g");
    write(w.scenario, { [how]: "" });
    w.go("g");
    expect(await wait(w)).toStartWith("[feat] stuck: The Builder changed nothing.");
    const maybe = "\nGitHub could not be reached, so its pull request may still be marked ready.";
    expect(state(w).reason.endsWith(maybe)).toBe(how === "gh-fails");
    expect(state(w).reason).not.toContain(READY);
    // Its text is not replaced by one that lacks what it said.
    expect(asked(w, "edit")).toHaveLength(0);
  });

  test("a first run that gets stuck opens none, and one for the finished work later", async () => {
    const w = world({ scenario: { build: [bad, bad, bad, done] } });
    write(w.scenario, { "gh-no-drafts": "" });
    expect(await w.feature()).toStartWith("[feat] stuck: Checks still fail after 3 attempts.");
    expect(state(w).reason).toEndWith(
      "\nGitHub allows no draft pull requests here, so none was opened. The work is on its branch.",
    );
    expect(state(w).prUrl).toBeUndefined();
    await steer(w, "try again");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(asked(w, "create").map((c) => c.args.includes("--draft"))).toEqual([true, false]);
  });
});

describe.concurrent("a message that changes nothing", () => {
  /** All but the message and what every run writes about itself. */
  const ownState = (w: World) => {
    const { messages: _, pid: __, spawnedAt: ___, ...rest } = state(w);
    return rest;
  };
  const kept = (w: World) => ({ state: ownState(w), remote: remote(w), local: local(w), did: did(w) });

  test.each(["done", "stuck"])("a question: a %s feature is as before", async (status) => {
    const build = status === "done" ? [done] : [bad, bad, bad];
    const w = world({ scenario: { build, reply: ["answer: Because it is simpler."] } });
    expect(await w.feature()).toStartWith(`[feat] ${status}`);
    const before = kept(w);
    expect(await out(w, "steer", "feat", "--wait", "why that way?")).toEndWith("[feat] Because it is simpler.");
    expect(await wait(w)).toStartWith(`[feat] ${status}`);
    expect(kept(w)).toEqual(before);
    expect(state(w).messages).toMatchObject([{ words: "why that way?", reply: "Because it is simpler." }]);
    expect(state(w).messages[0].goal).toBeUndefined();
  });

  test("a change that is too big, and a message that can't be read", async () => {
    const big = "## Change\nI will.\n\n## Request\nadd the feature\n\n## Recipe\ntoo big: it is five apps\n";
    const w = await finished({ reply: [big, null, null] });
    const before = kept(w);
    await steer(w);
    expect(await wait(w)).toStartWith("[feat] done");
    await steer(w, "hm");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(kept(w)).toEqual(before);
    expect(state(w).messages.map((m: any) => m.reply)).toEqual([
      "Nothing changed. This is too big: it is five apps",
      "I could not read this: the Dispatcher's report was rejected twice. Nothing changed. Send it again.",
    ]);
  });

  test("a question back waits for the user, and the answer is built", async () => {
    const w = await finished({ reply: ["question: Gold ones? Recommended: yes", "change"] });
    await steer(w);
    expect(await wait(w)).toStartWith("[feat] waiting for an answer: Gold ones?");
    expect(did(w)).toEqual(["create"]);
    await steer(w, "yes");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(state(w).messages.map((m: any) => m.goal)).toEqual(["Add the feature", undefined]);
    expect(did(w)).toEqual(["create", "edit", "ready"]);
  });

  test("a question back that the user drops, or can't be read: only the first ends it", async () => {
    const question = "question: Gold ones? Recommended: yes";
    const w = await finished({ reply: [question, null, null, "answer: Then it stays as it is."] });
    const before = kept(w);
    await steer(w);
    await wait(w);
    await steer(w, "hm");
    expect(await wait(w)).toStartWith("[feat] waiting for an answer: Gold ones?");
    await steer(w, "never mind");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(kept(w)).toEqual(before);
    expect(state(w).messages.map((m: any) => m.goal)).toEqual([undefined, undefined, undefined]);
    expect(w.calls().at(-1).prompt).toContain("drops this question");
  });

  test.each(["steer", "clean"])("merged while a question back is open: %s ends it", async (command) => {
    const w = await finished({ reply: ["question: Gold ones? Recommended: yes"] });
    const before = ownState(w);
    await steer(w);
    expect(await wait(w)).toStartWith("[feat] waiting for an answer");
    onGitHub(w, "MERGED");
    if (command === "steer") {
      expect((await w.cli(["steer", "feat", "yes"])).err).toBe("[feat] its pull request is merged.");
      expect(ownState(w)).toEqual(before);
      expect(readdirSync(join(w.home, "features", "feat", "messages"))).toHaveLength(1);
    }
    expect(await out(w, "clean")).toContain("[feat]");
    expect(existsSync(w.worktree())).toBe(false);
    expect(ownState(w)).toEqual(before);
  });
});

describe.concurrent("a change to stuck work", () => {
  test("with a draft: it becomes ready", async () => {
    const w = world({ scenario: { build: [bad, bad, bad, done] } });
    expect(await w.feature()).toStartWith("[feat] stuck");
    expect(asked(w, "create")[0].args).toContain("--draft");
    await steer(w);
    expect(await wait(w)).toStartWith("[feat] done");
    expect(did(w)).toEqual(["create", "edit", "ready"]);
    expect(state(w).blocked).toBeUndefined();
    expect(state(w).messages[0].goal).toBeUndefined();
  });

  test.each(["too big", "refused"])("before there was a spec: %s", async (kind) => {
    const w = world({ scenario: { dispatch: [kind, kind] } });
    const status = await w.feature();
    expect(status).toStartWith("[feat] stuck: ");
    if (kind === "too big") expect(status).toContain("lazyass steer feat <words>");
    expect(w.gh()).toEqual([]);
    await steer(w, "only the first part");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(did(w)).toEqual(["create"]);
    expect(asked(w, "create")[0].args).not.toContain("--draft");
  });

  test("after a failed setup, whatever that left behind", async () => {
    const setup = `import { existsSync, writeFileSync } from "node:fs";
writeFileSync("left.txt", "x");
if (!existsSync(process.env.SCENARIO + "/setup-works")) process.exit(1);
`;
    const w = world({ config: { ...CONFIG, setup: ["bun setup.ts"] }, files: { "setup.ts": setup } });
    expect(await w.feature()).toStartWith("[feat] stuck: Setup failed.");
    write(w.scenario, { "setup-works": "" });
    expect(await steer(w, "try again")).toBe("[feat] message saved; continuing.");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(w.files(w.origin, "lazyass/feat")).not.toContain("left.txt");
  });
});

describe.concurrent("a pull request that is over", () => {
  test("before the message: refused, and nothing is saved", async () => {
    const w = await finished();
    onGitHub(w, "MERGED");
    expect(await refused(w)).toBe("[feat] its pull request is merged.");
    onGitHub(w, "CLOSED");
    expect(await refused(w)).toBe("[feat] its pull request is closed.");
    write(w.scenario, { "gh-fails": "" });
    expect(await refused(w)).toContain("gh pr view failed: gh: not logged in");
    expect(agents(w)).toEqual(["dispatcher", "builder"]);
  });

  test.each(["MERGED", "CLOSED"])("while the change is built: %s", async (how) => {
    const w = await finished({ build: [done, { ...stars, gate: "g" }] });
    const old = remote(w);
    await steer(w);
    await w.atGate("g");
    onGitHub(w, how);
    w.go("g");
    const said = `Its pull request was ${how.toLowerCase()} without the last change.`;
    expect(await wait(w)).toStartWith(`[feat] stuck: ${said} What was done for it is on the branch lazyass/feat.`);
    expect(remote(w)).toBe(old);
    expect(did(w)).toEqual(["create"]);
    expect(w.files(w.project, "lazyass/feat")).toContain("stars.txt");
    // There is nothing to resume, no more messages, and the commits are not cleaned away.
    expect((await w.cli(["resume", "feat"])).out).toBe("[feat] is not paused: it is stuck.");
    expect((await w.cli(["steer", "feat", "more"])).err).toBe(`[feat] its pull request is ${how.toLowerCase()}.`);
    if (how === "MERGED")
      expect(await out(w, "clean")).toContain("has commits that are not in the merged pull request");
    expect(local(w)).not.toBe(old);
  });

  test("while a change is built that then gets stuck: that it lacks the change is what counts", async () => {
    const w = await finished({ build: [done, { gate: "g", steps: [] }] });
    await steer(w);
    await w.atGate("g");
    onGitHub(w, "MERGED");
    w.go("g");
    // Nothing was built, so it names no branch.
    expect(await wait(w)).toStartWith("[feat] stuck: Its pull request was merged without the last change.\n");
    expect(did(w)).toEqual(["create"]);
  });

  test("in the moment of the push: there is no second one either", async () => {
    const w = await finished();
    const merged = JSON.stringify({ state: "MERGED", headRefOid: remote(w) });
    write(w.scenario, { "merged.json": merged });
    write(w.project, { ".git/hooks/pre-push": '#!/bin/sh\ncp "$SCENARIO/merged.json" "$SCENARIO/pr.json"\n' });
    chmodSync(join(w.project, ".git", "hooks", "pre-push"), 0o755);
    await steer(w);
    expect(await wait(w)).toStartWith("[feat] stuck: Its pull request was merged without the last change.");
    expect(did(w)).toEqual(["create"]);
  });

  test("merged with the change, before the run could say so: it is done", async () => {
    const w = await finished();
    writeFileSync(join(w.scenario, "gh-gate"), "edit");
    await steer(w);
    await until(() => existsSync(join(w.scenario, "at-gh")), 150_000);
    await kill(w);
    rmSync(join(w.scenario, "gh-gate"));
    onGitHub(w, "MERGED");
    await out(w, "resume", "feat");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(asked(w, "create")).toHaveLength(1);
  });

  test("GitHub gives no answer before the push: nothing is pushed until it does", async () => {
    const w = await finished({ build: [done, { ...stars, gate: "g" }] });
    const old = remote(w);
    await steer(w);
    await w.atGate("g");
    write(w.scenario, { "gh-fails": "" });
    w.go("g");
    expect(await wait(w)).toStartWith("[feat] stuck: Handover failed: gh pr view failed");
    expect(remote(w)).toBe(old);
    expect((await w.cli(["steer", "feat", "more"])).err).toContain("lazyass resume feat");
    rmSync(join(w.scenario, "gh-fails"));
    await out(w, "resume", "feat");
    await wait(w);
    built(w);
  });
});

describe.concurrent("somebody else's work", () => {
  test("is not lost: the message is refused", async () => {
    const w = await finished();
    write(w.worktree(), { "mine.txt": "x" });
    expect(await refused(w)).toContain("uncommitted files in ");
    rmSync(join(w.worktree(), "mine.txt"));

    sh(w.worktree(), "git", "checkout", "-q", "--detach");
    expect(await refused(w)).toContain("does not have lazyass/feat checked out");
    sh(w.worktree(), "git", "checkout", "-q", "lazyass/feat");

    const clone = join(w.root, "clone");
    sh(w.root, "git", "clone", "-q", "-b", "lazyass/feat", w.origin, clone);
    const who = ["-c", "user.name=other", "-c", "user.email=other@example.invalid"];
    sh(clone, "git", ...who, "commit", "-q", "--allow-empty", "-m", "theirs");
    sh(clone, "git", "push", "-q", "origin", "lazyass/feat");
    const theirs = remote(w);
    expect(await refused(w)).toBe("[feat] lazyass/feat on GitHub has commits that the local branch lacks.");
    expect(remote(w)).toBe(theirs);
  });

  test("is not overwritten when it comes while the change is built", async () => {
    const w = await finished({ build: [done, { ...stars, gate: "g" }] });
    await steer(w);
    await w.atGate("g");
    const theirs = sh(w.project, ..."git commit-tree -p lazyass/feat -m theirs lazyass/feat^{tree}".split(" "));
    sh(w.project, "git", "push", "-q", "origin", `${theirs}:refs/heads/lazyass/feat`);
    w.go("g");
    expect(await wait(w)).toStartWith("[feat] stuck: Handover failed: git push");
    expect(remote(w)).toBe(theirs);
  });
});

describe.concurrent("a run that is killed", () => {
  const hanging = { hang: true };
  const child = (w: World) => until(() => existsSync(join(w.scenario, "child.pid")), 150_000);
  const resume = async (w: World) => {
    expect(await out(w, "resume", "feat")).toBe("[feat] resumed.");
    await wait(w);
    built(w);
  };

  test("while the message is read", async () => {
    const w = await finished({ reply: [hanging] });
    await steer(w);
    await child(w);
    expect(await out(w, "status", "feat")).toStartWith("[feat] running: reading a message");
    await kill(w);
    expect(state(w).ended).toMatchObject({ status: "done", prUrl: URL });
    await resume(w);
    expect(agents(w)).toEqual(["dispatcher", "builder", "reply", "reply", "builder"]);
  });

  test("while the message is read, which only is a question", async () => {
    const w = await finished({ reply: [hanging, "answer: Yes."] });
    await steer(w);
    await child(w);
    await kill(w);
    await out(w, "resume", "feat");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(did(w)).toEqual(["create"]);
    expect(state(w).messages).toHaveLength(1);
  });

  test("while the change is built", async () => {
    const w = await finished({ build: [done, { ...hanging, steps: [] }, stars] });
    await steer(w);
    await child(w);
    await kill(w);
    await resume(w);
    expect(agents(w).filter((a) => a === "reply")).toHaveLength(1);
  });

  // Before the push, after it, and before it is made ready.
  test.each(["view", "edit", "ready"])("in the handover, at: gh pr %s", async (at) => {
    const w = await finished({ build: [done, { ...stars, gate: "g" }] });
    const old = remote(w);
    await steer(w);
    await w.atGate("g");
    writeFileSync(join(w.scenario, "gh-gate"), at);
    w.go("g");
    await until(() => existsSync(join(w.scenario, "at-gh")), 150_000);
    expect(remote(w) === old).toBe(at === "view");
    await kill(w);
    rmSync(join(w.scenario, "gh-gate"));
    await resume(w);
    expect(agents(w)).toEqual(["dispatcher", "builder", "reply", "builder"]);
  });

  test.each(["kill", "pause"])("while the pull request is told that the change is stuck: %s", async (how) => {
    const w = await finished({ build: [done, { steps: [] }, stars] });
    writeFileSync(join(w.scenario, "gh-gate"), "edit");
    await steer(w);
    await until(() => existsSync(join(w.scenario, "at-gh")), 150_000);
    if (how === "kill") await kill(w);
    else await out(w, "pause", "feat", "--now");
    rmSync(join(w.scenario, "gh-gate"));
    await resume(w);
    expect(asked(w, "edit").at(-1).body).not.toContain("## Stuck");
    expect(asked(w, "edit").at(-1).args).toContain("--title");
  });

  test("paused and cancelled in the middle", async () => {
    const w = await finished({ reply: [hanging] });
    await steer(w);
    await child(w);
    await out(w, "pause", "feat", "--now");
    expect(await out(w, "status", "feat")).toStartWith("[feat] paused by you, at: reading a message");
    expect(await steer(w, "and more")).toContain(
      "It is read now, and the thread stays paused until: lazyass resume feat",
    );
    expect(await out(w, "cancel", "feat")).toStartWith("[feat] cancelled");
    expect(did(w)).toEqual(["create", "close"]);
    expect((await w.cli(["steer", "feat", "more"])).err).toContain("is cancelled and can't be steered");
  });
});

describe.concurrent("a message that comes at a bad moment", () => {
  test("during a step that ends in being stuck with nothing pushed: it is read", async () => {
    const w = world({ scenario: { build: [{ gate: "g", steps: [] }, done] } });
    await w.cli(["start", "--name", "feat", "add the feature"]);
    await w.atGate("g");
    await steer(w);
    w.go("g");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(state(w).messages).toHaveLength(1);
  });

  test("the same, with only a question: it is stuck after the reply", async () => {
    const w = world({ scenario: { build: [{ gate: "g", steps: [] }], reply: ["answer: Yes."] } });
    await w.cli(["start", "--name", "feat", "add the feature"]);
    await w.atGate("g");
    await steer(w);
    w.go("g");
    expect(await wait(w)).toStartWith("[feat] stuck: The Builder changed nothing.");
    expect(state(w)).toMatchObject({ phase: "blocked", messages: [{ reply: "Yes." }] });
  });

  test("before a retry: it is read then", async () => {
    const w = world({ scenario: { build: [{ ...bad, gate: "g" }, done] } });
    await w.cli(["start", "--name", "feat", "add the feature"]);
    await w.atGate("g");
    await steer(w);
    w.go("g");
    expect(await wait(w)).toStartWith("[feat] done");
    expect(agents(w)).toEqual(["dispatcher", "builder", "reply", "builder"]);
    expect(w.calls()[3].prompt).toContain("The new way");
  });

  test("while something else has the feature: refused unsaved, and handled once when it is sent again", async () => {
    const w = await finished();
    const held = lockFile(join(w.home, "features", "feat", "lock.db"), 1000)!;
    try {
      expect(await refused(w)).toBe("[feat] is busy. Try again in a moment.");
    } finally {
      held.close();
    }
    await steer(w);
    expect(await wait(w)).toStartWith("[feat] done");
    expect(state(w).messages).toHaveLength(1);
    built(w);
  });

  test("while git fetches elsewhere: looking at GitHub writes nothing that is shared", async () => {
    const w = await finished();
    // Any fetch in the worktree fails now, as one can when several write this file at once.
    const dir = sh(w.worktree(), "git", "rev-parse", "--absolute-git-dir");
    rmSync(join(dir, "FETCH_HEAD"), { force: true });
    mkdirSync(join(dir, "FETCH_HEAD"));
    expect(await steer(w)).toBe("[feat] message saved; continuing.");
    await wait(w);
    built(w);
  });

  test("a wrong config.toml refuses it unsaved", async () => {
    const w = await finished();
    write(w.home, { "config.toml": "featurs = 5" });
    expect(await refused(w)).toContain("config.toml");
  });
});

test("a feature that builds on a changed one is updated from it, and handed over", async () => {
  const w = world();
  const other = w.own("other", { build: [done, { ...commit({ "notes.txt": "theirs" }), gate: "g" }] });
  await other.start();
  expect(await other.run("status", "other", "--wait")).toStartWith("[other] done");
  write(join(w.root, "scenario-new"), {
    "pr-1.json": JSON.stringify({ state: "OPEN", headRefOid: "0".repeat(40) }),
    "gh-number": "2",
  });
  const mine = commit({ "mine.txt": "x", "notes.txt": "mine" });
  const feat = w.own("new", { build: [{ ...mine, gate: "g" }, commit({ "notes.txt": "both" })] });
  await feat.run("start", "--name", "new", "--from", "other", "more");
  await feat.atGate();
  // The other one changes after this one has begun.
  await other.run("steer", "other", "notes too");
  await other.atGate();
  other.go();
  expect(await other.run("status", "other", "--wait")).toStartWith("[other] done");
  feat.go();
  expect(await feat.run("status", "new", "--wait")).toStartWith("[new] done");
  expect(sh(w.origin, "git", "show", "lazyass/new:notes.txt")).toBe("both");
  sh(w.origin, "git", "merge-base", "--is-ancestor", "lazyass/other", "lazyass/new");
  expect(sh(w.origin, "git", "diff", "--name-only", "lazyass/other...lazyass/new").split("\n")).toEqual([
    "mine.txt",
    "notes.txt",
  ]);
});

test("the files of a message are left alone when the command is killed before the feature goes on", async () => {
  const w = await finished();
  // As `leave` saves it. The sender got no answer, and sends it again over HTTP: see api-actions.test.ts.
  const dir = join(w.home, "features", "feat", "messages");
  mkdirSync(dir);
  writeFileSync(join(dir, `${String(Date.now()).padStart(15, "0")}-${crypto.randomUUID()}`), "add stars");
  await steer(w, "in gold");
  expect(await wait(w)).toStartWith("[feat] done");
  expect(state(w).messages.map((m: any) => m.words)).toEqual(["add stars", "in gold"]);
  expect(readdirSync(dir)).toHaveLength(2);
  expect(readFileSync(join(w.worktree(), ".lazyass", "spec.md"), "utf8")).toContain("The new way");
});
