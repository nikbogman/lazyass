// Where a project has its config and its feature map: in `.lazyass/`, or where older versions had them.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { builderPermissions } from "../src/agents/permissions.ts";
import { CONFIG_FILES, loadConfig } from "../src/config.ts";
import type { State } from "../src/state.ts";
import { PLAN } from "./fake.ts";
import { cleanup, CONFIG, sh, toml, world, write } from "./helpers.ts";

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

test("a start is refused when git would leave the map out, or the project uses lazyass's own file", async () => {
  const w = world({
    config: { ...CONFIG, verify: { start: START } },
    files: { ".lazyass/map/README.md": "One screen.\n" },
  });
  write(w.project, { ".gitignore": ".env\nlocal/\n.lazyass/\n" });
  const lost = await w.cli(["start", "--name", "feat", "add it"]);
  expect(lost.code).toBe(1);
  expect(lost.err).toContain("[feat] not started: git ignores .lazyass/map, so new files of the feature map would get");
  expect(existsSync(w.worktree())).toBe(false);
  write(w.project, { ".gitignore": ".env\nlocal/\n", ".lazyass/.gitignore": "*\n" });
  sh(w.project, "git", "add", "-f", ".lazyass/.gitignore");
  expect((await w.cli(["start", "--name", "feat", "add it"])).err).toContain("Remove it from the project.");

  // Ignoring the folder is fine without a map in git.
  const plain = world();
  write(plain.project, { ".gitignore": ".env\nlocal/\n.lazyass/\n" });
  expect(await plain.feature()).toStartWith("[feat] done");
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
