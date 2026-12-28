import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";

import { cleanup, world, write } from "./helpers.ts";

setDefaultTimeout(120_000);
afterAll(cleanup);

test("status of one feature shows what its agents used", async () => {
  const w = world();
  // The fake agents cost nothing and take no time worth showing.
  expect(await w.feature()).toMatch(
    /^Used: 2 agent runs, \d+ s, \$0\.00 at API prices \(dispatcher \$0\.00, builder \$0\.00\)$/m,
  );
  expect((await w.cli(["status"])).out).not.toContain("Used:");

  const used = async (...lines: (object | string)[]) => {
    const text = lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n");
    write(join(w.home, "features", "feat"), { "log.jsonl": text });
    const { code, out } = await w.cli(["status", "feat"]);
    expect(code).toBe(0);
    return out.split("\n").find((l) => l.startsWith("Used:"));
  };
  const run = (agent: string, durationMs: number, costUsd?: number) => ({ agent, durationMs, costUsd });
  expect(
    await used(
      run("dispatcher", 60_000, 0.312),
      run("planner", 120_000, 0.8),
      { command: "bun test", code: 0 },
      run("builder", 100_000, 0.7),
      run("builder", 80_000, 0.5),
      '{"agent":"builder","durationMs":99',
      "null",
      run("reviewer", 60_000, 1.169),
    ),
  ).toBe(
    "Used: 5 agent runs, 7 min, $3.48 at API prices (dispatcher $0.31, planner $0.80, builder $1.20, reviewer $1.17)",
  );
  expect(await used(run("dispatcher", 59_700, 0.2), run("builder", 4_200_000))).toBe(
    "Used: 2 agent runs, 1 h 11 min, $0.20 at API prices (dispatcher $0.20)",
  );
  expect(await used(run("dispatcher", 41_000))).toBe("Used: 1 agent run, 41 s");
  expect(await used({ command: "bun test", code: 0 })).toBeUndefined();
});
