// Checks the tasks of a plan and prints the order they can be done in. Runs with node or bun.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) fail(["Usage: check.mjs scratch/<slug>"]);
if (!existsSync(join(dir, "spec.md"))) fail([`No spec.md in ${dir}`]);
const folder = join(dir, "tasks");
const files = existsSync(folder)
  ? readdirSync(folder)
      .filter((f) => f.endsWith(".md"))
      .sort()
  : [];
if (!files.length) fail([`No tasks in ${folder}`]);

function fail(problems) {
  console.error(problems.join("\n"));
  process.exit(1);
}

const problems = [];
const tasks = new Map();
for (const file of files) {
  const text = readFileSync(join(folder, file), "utf8").replace(/\r\n/g, "\n");
  const bad = (why) => problems.push(`${file}: ${why}`);
  const [, id, title] = /^# (\d+): (.+)/.exec(text) ?? [];
  if (!id) {
    bad('must start with "# 01: <title>"');
    continue;
  }
  if (!file.startsWith(`${id}-`)) bad(`the title says ${id}, the file name doesn't`);
  if (tasks.has(id)) bad(`${id} is used twice`);
  const line = (key) => new RegExp(`^${key}:[ \\t]*(.*)$`, "m").exec(text)?.[1].trim() ?? "";
  const section = (name) =>
    text
      .split(/^## /m)
      .find((s) => s.startsWith(`${name}\n`))
      ?.slice(name.length)
      .trim() ?? "";
  const list = (s) =>
    s
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
  const blocked = line("Blocked by");
  const touches = list(line("Touches")).map((p) =>
    p
      .replace(/`/g, "")
      .replace(/\\/g, "/")
      .replace(/^\.(\/|$)/, "")
      .replace(/[^/]*[*?].*$/, "")
      .replace(/\/$/, "")
      .toLowerCase(),
  );
  if (!blocked) bad('no "Blocked by:" (use "none")');
  if (!touches.length) bad('no "Touches:"');
  if (!section("What")) bad('nothing under "## What"');
  if (!/^- \[[ x]\] \S/m.test(section("Done when"))) bad('no "- [ ]" under "## Done when"');
  if (!section("Proof")) bad('nothing under "## Proof"');
  tasks.set(id, { id, title, touches, blockers: /^none\b/i.test(blocked) ? [] : list(blocked) });
}
for (const t of tasks.values())
  for (const b of t.blockers) if (!tasks.has(b)) problems.push(`${t.id}: blocked by ${b}, which is not a task`);
if (problems.length) fail(problems);

// Everything a task waits for, directly or not. Rounds: what can start together.
const before = new Map();
const rounds = [];
while (before.size < tasks.size) {
  const ready = [...tasks.values()].filter((t) => !before.has(t.id) && t.blockers.every((b) => before.has(b)));
  if (!ready.length)
    fail([`These tasks wait for each other: ${[...tasks.keys()].filter((id) => !before.has(id)).join(", ")}`]);
  for (const t of ready) before.set(t.id, new Set(t.blockers.flatMap((b) => [b, ...before.get(b)])));
  rounds.push(ready);
}

const same = (a, b) => !a || !b || a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`); // "" is the whole project
const all = [...tasks.values()];
for (const [i, a] of all.entries())
  for (const b of all.slice(i + 1)) {
    if (before.get(a.id).has(b.id) || before.get(b.id).has(a.id)) continue;
    const shared = a.touches.find((p) => b.touches.some((q) => same(p, q)));
    if (shared !== undefined)
      problems.push(`${a.id} and ${b.id} both touch ${shared || "everything"}, so one must block the other`);
  }
if (problems.length) fail(problems);

for (const [i, round] of rounds.entries())
  console.log(
    `${i + 1}. ${round.map((t) => `${t.id} ${t.title}${t.blockers.length ? ` (after ${t.blockers.join(", ")})` : ""}`).join("  |  ")}`,
  );
