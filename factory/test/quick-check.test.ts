// `quickCheck` in .lazyass/config.toml, through the real command with a fake agent.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";

import { cleanup, CONFIG, world } from "./helpers.ts";

setDefaultTimeout(180_000);
afterAll(cleanup);

const QUICK = "bun quick.ts";
const NOTE = "## Check commands (the only ones you may run besides git)";
const commit = (path: string, text: string) => ({ write: { [path]: text }, commit: true });

type World = ReturnType<typeof world>;
const withQuick = (scenario: object = {}) =>
  world({ scenario, config: { ...CONFIG, copy: [".env"], quickCheck: QUICK }, files: { ".env": "X=1" } });
const builders = (w: World) => w.calls().filter((c) => c.agent === "builder");

/** The `Bash(...)` deny rules as the agent's program reads them: ":*" at the end is a prefix, "*" is any text. */
function refuses(deny: string[], command: string): boolean {
  const literal = (t: string) => t.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", "[\\s\\S]*");
  return deny.some((rule) => {
    const body = /^Bash\((.*)\)$/.exec(rule)?.[1];
    if (body === undefined) return false;
    const pattern = body.endsWith(":*") ? `${literal(body.slice(0, -2))}( [\\s\\S]*)?` : literal(body);
    return new RegExp(`^${pattern}$`).test(command);
  });
}

describe.concurrent("quickCheck", () => {
  test("adds one allow rule, deny rules and a part of the prompt, and nothing without the key", async () => {
    const plain = world({ config: { ...CONFIG, copy: [".env"] }, files: { ".env": "X=1" } });
    const quick = world({
      config: { ...CONFIG, copy: [".env"], quickCheck: `  ${QUICK}  ` },
      files: { ".env": "X=1" },
    });
    expect(await plain.feature()).toStartWith("[feat] done");
    expect(await quick.feature()).toStartWith("[feat] done");
    const [without] = builders(plain);
    const [keyed] = builders(quick);

    expect(keyed.permissions.allow).toEqual([...without.permissions.allow, `Bash(${QUICK}:*)`]);
    expect(keyed.permissions.allow).toContain("Bash(bun check.ts)");
    expect(keyed.permissions.deny).toEqual(expect.arrayContaining(without.permissions.deny));
    expect(without.permissions.deny.filter((r: string) => r.includes(QUICK))).toEqual([]);

    for (const args of [
      ".lazyass/config.toml",
      "secrets/key.txt",
      "secrets\\key.txt",
      ".env",
      "sub/.env",
      "../x",
      "src/../../x",
      "/etc/x",
      "src/a.ts /etc/x",
      '"/etc/x"',
      "~/x",
      "$HOME/x",
      "C:/x",
      '"C:\\x"',
    ])
      expect([args, refuses(keyed.permissions.deny, `${QUICK} ${args}`)]).toEqual([args, true]);
    expect(refuses(keyed.permissions.deny, `${QUICK} src/a.ts src/b.test.ts`)).toBe(false);

    expect(keyed.prompt).toContain(`## Quick check\n${QUICK}\n`);
    expect(keyed.prompt).toContain("run it with the paths of only the files you work on");
    expect(keyed.prompt).toContain("Run the check commands above at most once, before you finish.");
    expect(keyed.instructions).toBe(without.instructions);

    expect(without.prompt).toContain(NOTE);
    expect(without.prompt).not.toContain("Quick check");
    expect(without.prompt).not.toContain("quick check");
  });

  test("only the Builder is shown or allowed it", async () => {
    const w = withQuick({
      dispatch: ["feature"],
      build: [commit("feature.txt", "done"), commit("part.txt", "x")],
    });
    expect(await w.feature()).toStartWith("[feat] done");
    const others = w.calls().filter((c) => c.agent !== "builder");
    expect(others.map((c) => c.agent)).toEqual(["dispatcher", "planner", "reviewer"]);
    for (const c of others) {
      expect(c.prompt).not.toContain(QUICK);
      expect(c.permissions.allow.filter((r: string) => r.startsWith("Bash("))).toEqual([]);
    }
  });

  test("lazyass still runs the full check after each attempt, never the quick one", async () => {
    const w = withQuick({ build: [commit("feature.txt", "bad"), commit("feature.txt", "done")] });
    expect(await w.feature()).toStartWith("[feat] done");
    expect(builders(w)).toHaveLength(2);
    const ran = w.log().flatMap((l) => (l.command ? [[l.command, l.code]] : []));
    expect(ran).toEqual([
      ["bun check.ts", 1],
      ["bun check.ts", 0],
    ]);
  });

  test("survives a pause and resume", async () => {
    const w = withQuick({
      dispatch: ["feature"],
      build: [{ ...commit("feature.txt", "done"), gate: "a" }, commit("part.txt", "x")],
    });
    await w.cli(["start", "--name", "feat", "add the feature"]);
    await w.atGate("a");
    await w.cli(["pause", "feat"]);
    w.go("a");
    expect((await w.cli(["status", "feat", "--wait"])).out).toStartWith("[feat] paused");
    expect(w.state().config.quickCheck).toBe(QUICK);
    await w.cli(["resume", "feat"]);
    expect((await w.cli(["status", "feat", "--wait"])).out).toStartWith("[feat] done");
    expect(builders(w)).toHaveLength(2);
    expect(builders(w)[1].permissions.allow).toContain(`Bash(${QUICK}:*)`);
    expect(builders(w)[1].prompt).toContain(`## Quick check\n${QUICK}\n`);
  });
});
