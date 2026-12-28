import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// One test starts several processes in a row, which is slow while the other tests run.
setDefaultTimeout(60_000);

const task = (
  id: string,
  blocked: string,
  touches: string,
  rest = "## What\nx\n\n## Done when\n- [ ] y\n\n## Proof\n`bun test`\n",
) => `# ${id}: Task ${id}\nBlocked by: ${blocked}\nTouches: ${touches}\n\n${rest}`;

function check(tasks: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "plan-"));
  try {
    mkdirSync(join(dir, "tasks"));
    writeFileSync(join(dir, "spec.md"), "# s");
    for (const [name, text] of Object.entries(tasks)) writeFileSync(join(dir, "tasks", name), text);
    const r = Bun.spawnSync([process.execPath, join(import.meta.dir, "check.mjs"), dir]);
    return { code: r.exitCode, text: r.stdout.toString() + r.stderr.toString() };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a good plan prints what can start together", () => {
  const r = check({
    "01-a.md": task("01", "none", "src/a"),
    "02-b.md": task("02", "01", "src/b, src/a"),
    "03-c.md": task("03", "01", "src/ab").replace(/\n/g, "\r\n"),
  });
  expect(r).toEqual({ code: 0, text: "1. 01 Task 01\n2. 02 Task 02 (after 01)  |  03 Task 03 (after 01)\n" });
});

test("a bad plan says why", () => {
  const says = (tasks: Record<string, string>, words: string) => {
    const r = check(tasks);
    expect(r.text).toContain(words);
    expect(r.code).toBe(1);
  };
  says({ "01-a.md": task("01", "02", "a"), "02-b.md": task("02", "01", "b") }, "wait for each other: 01, 02");
  says(
    { "01-a.md": task("01", "none", "src/"), "02-b.md": task("02", "none", "src/b.ts") },
    "01 and 02 both touch src",
  );
  says({ "01-a.md": task("01", "none", "."), "02-b.md": task("02", "none", "b") }, "both touch");
  says({ "01-a.md": task("01", "none", "src/*.ts"), "02-b.md": task("02", "none", "./src/b.ts") }, "both touch src");
  says({ "01-a.md": task("01", "07", "a") }, "07, which is not a task");
  says(
    { "01-a.md": task("01", "none", "a", "## What\nx\n\n## Done when\n- [ ] y\n\n## Proof\n") },
    'nothing under "## Proof"',
  );
  says({}, "No tasks");
});
