// Where a project has its config and its feature map: in `.lazyass/`, or where older versions had them.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";

import { builderPermissions } from "../src/agents/permissions.ts";
import { CONFIG_FILES, loadConfig } from "../src/config.ts";
import { knownReason } from "../src/reason.ts";
import type { State } from "../src/state.ts";
import { PLAN } from "./fake.ts";
import { cleanup, commitToMain, CONFIG, sh, toml, world, write } from "./helpers.ts";

setDefaultTimeout(120_000);
afterAll(cleanup);

type World = ReturnType<typeof world>;
const START = "bun scripts/verify.ts";
const feature = (covers: string) => `---\ncovers: ${covers}\n---\n# A screen\n`;
const inBranch = (w: World) =>
  sh(w.origin, "git", "diff", "--no-renames", "--name-only", "main...lazyass/feat").split("\n");
/** Moves what is there to the old places. */
function makeOld(w: World) {
  write(w.project, {
    "lazyass.toml": toml({ ...CONFIG, verify: { map: "docs/features", start: START } }),
    "docs/features/README.md": "Two screens.\n",
    "docs/features/list.md": feature("list.ts"),
  });
  rmSync(join(w.project, ".lazyass"), { recursive: true });
  sh(w.project, "git", "add", "-A");
  sh(w.project, "git", "commit", "-q", "-m", "the old places");
  sh(w.project, "git", "push", "-q", "origin", "main");
}

test("the map goes along, a new file of it too, and what agents hand each other doesn't", async () => {
  const w = world({
    config: { ...CONFIG, verify: { start: START } },
    files: { ".lazyass/map/README.md": "One screen.\n" },
    scenario: {
      build: [
        {
          write: {
            "feature.txt": "done",
            ".lazyass/map/README.md": "Two screens.\n",
            ".lazyass/map/new.md": feature("feature.txt"),
            ".lazyass/progress.md": "- a screen",
          },
        },
      ],
    },
  });
  expect(await w.feature()).toStartWith("[feat] done");
  expect(inBranch(w)).toEqual([".lazyass/map/README.md", ".lazyass/map/new.md", "feature.txt"]);
  expect(w.calls().find((c) => c.agent === "builder").prompt).toContain("`.lazyass/map/` describes the app's screens");

  // Cancelling keeps the feature state, and not a copy of what the branch has.
  expect((await w.cli(["cancel", "feat"])).code).toBe(0);
  expect(existsSync(w.worktree())).toBe(false);
  const kept = readdirSync(join(w.home, "features", "feat", "feature-state"));
  expect(kept).toContain("progress.md");
  expect(kept).toContain("request.md");
  expect(kept).not.toContain("map");
  expect(kept).not.toContain("config.toml");
});

test("a project with the old places works as before, and with both the new ones count", async () => {
  const w = world({
    scenario: { build: [{ write: { "feature.txt": "done", "docs/features/new.md": feature("feature.txt") } }] },
  });
  makeOld(w);
  expect(await w.feature()).toStartWith("[feat] done");
  expect(inBranch(w)).toEqual(["docs/features/new.md", "feature.txt"]);
  expect((await w.cli(["map"])).code).toBe(0);
  write(w.project, { "lazyass.toml": toml(CONFIG) });
  expect((await w.cli(["map"])).err).toContain('lazyass.toml has no "verify"');
  write(w.project, { "lazyass.toml": "check = 3" });
  expect(() => loadConfig(w.project)).toThrow(/^lazyass\.toml: "check" must be/);
  write(w.project, { ".lazyass/config.toml": toml({ ...CONFIG, preview: "bun new" }) });
  expect(loadConfig(w.project).preview).toBe("bun new");
  expect((await w.cli(["map"])).err).toContain('.lazyass/config.toml has no "verify"');
});

test("a thread of an older version goes on, also when main has moved the config and the map meanwhile", async () => {
  const w = world({
    scenario: {
      dispatch: ["feature"],
      visible: false,
      plan: [PLAN.replace("## Depends on\nNone", "## Depends on\n- lib.txt")],
      build: [
        { write: { "feature.txt": "done", "docs/features/list.md": `${feature("list.ts")}More.\n` }, gate: "g" },
        { write: { "part.txt": "x" }, commit: true },
        // After the merge the checks fail once.
        { write: { "fixed.txt": "x", ".lazyass/map/new.md": feature("fixed.txt") } },
      ],
    },
  });
  makeOld(w);
  await w.cli(["start", "--name", "feat", "add the feature"]);
  await w.atGate("g");
  await w.cli(["pause", "feat"]);
  w.go("g");
  expect((await w.cli(["status", "feat", "--wait"])).out).toStartWith("[feat] paused");
  write(w.worktree(), { ".lazyass/.gitignore": "*\n" }); // as older versions wrote it

  sh(w.project, "git", "rm", "-q", "lazyass.toml");
  write(w.project, { ".lazyass/config.toml": toml({ ...CONFIG, verify: { start: START } }), "lib.txt": "new" });
  sh(w.project, "git", "mv", "docs/features", ".lazyass/map");
  const check = `if (!(await Bun.file("fixed.txt").exists())) { console.log("needs fixed.txt"); process.exit(1); }`;
  write(w.project, { "check.ts": check });
  sh(w.project, "git", "add", "-A");
  sh(w.project, "git", "commit", "-q", "-m", "the new places");
  sh(w.project, "git", "push", "-q", "origin", "main");

  await w.cli(["resume", "feat"]);
  expect((await w.cli(["status", "feat", "--wait"])).out).toStartWith("[feat] done");
  expect(inBranch(w)).toEqual([".lazyass/map/list.md", ".lazyass/map/new.md", "feature.txt", "fixed.txt", "part.txt"]);
  const builders = w.calls().filter((c) => c.agent === "builder");
  expect(builders[1].prompt).toContain("`docs/features/` describes the app's screens");
  expect(builders[2].prompt).toContain("`.lazyass/map/` describes the app's screens");
});

const RULES = ".env\nlocal/\n.lazyass/\n";
/** Nothing is left of it: no worktree, branch, state or listing. */
async function refused(w: World) {
  const r = await w.cli(["start", "--name", "feat", "add it"]);
  expect(r.code).toBe(1);
  expect(existsSync(w.worktree())).toBe(false);
  expect(sh(w.project, "git", "worktree", "list").split("\n")).toHaveLength(1);
  expect(sh(w.project, "git", "branch", "--list", "lazyass/*")).toBe("");
  expect(existsSync(join(w.home, "features", "feat", "feature-state"))).toBe(false);
  expect((await w.cli(["status"])).out).toBe("No features yet.");
  return r.err;
}

test("a start is refused when git would leave the first file of the map out", async () => {
  const w = world({ config: { ...CONFIG, verify: { start: START } }, files: { ".gitignore": RULES } });
  // The config was committed before the rule.
  expect(await refused(w)).toBe(
    '[feat] not started: git ignores .lazyass/map, so new files of the feature map would get lost. Take the rule ".lazyass/" out of .gitignore.',
  );

  // The rule may also be one that is not in git.
  commitToMain(w.project, { ".gitignore": ".env\nlocal/\n" });
  write(w.project, { ".git/info/exclude": ".lazyass\n" });
  expect(await refused(w)).toMatch(/Take the rule "\.lazyass" out of \S*[\\/]info[\\/]exclude\.$/);
  rmSync(join(w.project, ".git", "info", "exclude"));

  // Whatever the files are called that the map has already.
  commitToMain(w.project, { ".lazyass/map/new.md": feature("list.ts") });
  commitToMain(w.project, { ".gitignore": RULES });
  expect(await refused(w)).toContain('Take the rule ".lazyass/" out of .gitignore.');
  commitToMain(w.project, { ".gitignore": ".env\nlocal/\n" });
  expect(await w.feature()).toStartWith("[feat] done");
});

test("the rules of the commit that a feature starts from count, not those of the user's checkout", async () => {
  const w = world({
    config: { ...CONFIG, verify: { start: START } },
    files: { ".lazyass/map/README.md": "One screen.\n" },
  });
  const back = () => sh(w.project, "git", "reset", "-q", "--hard", "HEAD~");
  commitToMain(w.project, { ".gitignore": RULES });
  back();
  expect(await refused(w)).toContain("out of .gitignore.");
  sh(w.project, "git", "merge", "-q", "origin/main");
  commitToMain(w.project, { ".gitignore": ".env\nlocal/\n", ".lazyass/.gitignore": "*\n" });
  back();
  expect(await refused(w)).toContain("lazyass needs .lazyass/.gitignore for itself. Remove it from the project.");
});

test("an update that would make git leave the map out is undone, and says why", async () => {
  const notes = "one\ntwo\nthree\nfour\nfive\n";
  const w = world({
    config: { ...CONFIG, verify: { start: START } },
    files: { ".lazyass/map/README.md": "One screen.\n", ".lazyass/map/new.md": feature("list.ts"), "notes.txt": notes },
    scenario: {
      build: [{ write: { "feature.txt": "done", "notes.txt": notes.replace("one", "ONE") }, commit: true }],
    },
  });
  expect(await w.feature()).toStartWith("[feat] done");
  const before = sh(w.worktree(), "git", "rev-parse", "HEAD");
  commitToMain(w.project, { ".gitignore": RULES, "notes.txt": notes.replace("five", "FIVE") });
  write(w.scenario, { "pr.json": JSON.stringify({ state: "OPEN", headRefOid: before }) });
  await w.cli(["update", "feat"]);
  const why =
    "With the update, git ignores .lazyass/map, so new files of the feature map would get lost. Take the rule for it out of .gitignore on the branch it is updated from, or out of your own rules, as in .git/info/exclude.";
  const out = (await w.cli(["status", "feat", "--wait"])).out;
  expect(out).toStartWith(`[feat] stuck: The update from main failed and was undone: ${why}\n`);
  expect(sh(w.worktree(), "git", "rev-parse", "HEAD")).toBe(before);
  // The page says it without the name of a branch.
  expect(knownReason(w.state().reason)).toBe(`The update failed and was undone. ${why}`);
  expect(w.calls().filter((c) => c.agent === "builder")).toHaveLength(1);
});

test.each([
  ["taken out", ".env\nlocal/\ndist/\n", "[feat] done"],
  ["kept", `${RULES}dist/\n`, "[feat] stuck: The update from main failed and was undone: With the update, git ignores"],
])("a rule against the map in a .gitignore with a conflict counts as it was resolved: %s", async (_, resolved, end) => {
  const w = world({
    files: { ".gitignore": RULES },
    scenario: {
      build: [
        { write: { "feature.txt": "done", ".gitignore": `${RULES}dist/\n` }, commit: true },
        { write: { ".gitignore": resolved }, commit: true },
      ],
    },
  });
  makeOld(w);
  expect(await w.feature()).toStartWith("[feat] done");
  sh(w.project, "git", "rm", "-q", "lazyass.toml");
  const config = { ".lazyass/config.toml": toml({ ...CONFIG, verify: { start: START } }) };
  write(w.project, config);
  sh(w.project, "git", "mv", "docs/features", ".lazyass/map");
  commitToMain(w.project, { ...config, ".gitignore": ".env\nlocal/\n" });
  const pr = { state: "OPEN", headRefOid: sh(w.worktree(), "git", "rev-parse", "HEAD") };
  write(w.scenario, { "pr.json": JSON.stringify(pr) });
  await w.cli(["update", "feat"]);
  expect((await w.cli(["status", "feat", "--wait"])).out).toStartWith(end);
  const last = w.calls().findLast((c) => c.agent === "builder");
  expect(last.prompt).toContain("### Conflicted files\n.gitignore");
});

test("ignoring .lazyass is fine when the map is elsewhere, or there is none", async () => {
  const w = world({ files: { ".gitignore": RULES } });
  expect(await w.feature()).toStartWith("[feat] done");
});

test("a project whose .lazyass is lazyass's own folder keeps lazyass.toml", async () => {
  const w = world();
  const old = toml({ ...CONFIG, preview: "bun old" });
  sh(w.project, "git", "rm", "-q", ".lazyass/config.toml");
  commitToMain(w.project, { "lazyass.toml": old, ".gitignore": RULES });
  rmSync(join(w.project, ".lazyass"), { recursive: true, force: true });
  renameSync(w.home, join(w.project, ".lazyass"));
  symlinkSync(join(w.project, ".lazyass"), w.home, "junction"); // LAZYASS_HOME leads there through a link
  write(w.home, { "config.toml": "features = 5\n" });
  expect(await w.feature()).toStartWith("[feat] done");
  expect(w.state().config.preview).toBe("bun old");
  const fails = async (config: string, ...args: string[]) => {
    write(w.project, { "lazyass.toml": config });
    const r = await w.cli(args);
    expect(r.code).toBe(1);
    return r.err;
  };
  const verify = (table: object) => toml({ ...CONFIG, verify: { start: START, ...table } });
  expect(await fails(toml(CONFIG), "map")).toContain('lazyass.toml has no "verify"');
  expect(await fails(verify({}), "map")).toContain('lazyass.toml: "verify.map" must be');
  expect(await fails(verify({ map: ".lazyass/map" }), "map")).toContain('"verify.map" must be outside .lazyass');
  expect(await fails(verify({ map: "docs/features" }), "map")).toContain("There is no docs/features/README.md");
  rmSync(join(w.project, "lazyass.toml"));
  expect((await w.cli(["start", "add it"])).err).toContain(`No lazyass.toml in `);

  // The one in the home folder is lazyass's own too while LAZYASS_HOME is another.
  const env = { HOME: w.project, USERPROFILE: w.project, LAZYASS_HOME: join(w.root, "other") };
  expect((await w.cli(["map"], { env })).err).toContain(`No lazyass.toml in `);
});

test("agents can't open the config by its name in another case", () => {
  const { deny } = builderPermissions({ config: { ...CONFIG, setup: [], copy: [] } } as unknown as State);
  for (const tool of ["Read", "Edit"])
    for (const file of CONFIG_FILES)
      for (const name of [file, file.toUpperCase(), file.replace("lazyass", "Lazyass")]) {
        const rules = deny.flatMap((rule) => (rule.startsWith(`${tool}(./`) ? [rule.slice(tool.length + 3, -1)] : []));
        expect([tool, name, rules.some((rule) => new Bun.Glob(rule).match(name))]).toEqual([tool, name, true]);
      }
});
