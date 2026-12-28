// The warning in `status` when unfinished features touch the same files.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";

import { cleanup, world } from "./helpers.ts";

setDefaultTimeout(180_000);
afterAll(cleanup);

/** A Builder that commits a file and then waits for the test. */
const held = (path: string, text = "done") => ({ write: { [path]: text }, commit: true, gate: "g" });
const quick = (path: string) => ({ build: [held(path)] });
const planned = { dispatch: ["feature"], build: [held("feature.txt")] };

type World = ReturnType<typeof world>;
const list = async (w: World) => (await w.cli(["status"])).out.split("\n");
const line = async (w: World, name: string) => (await list(w)).find((l) => l.startsWith(`[${name}]`));
const overlapLines = (status: string) => status.split("\n").filter((l) => l.startsWith("Overlap:"));

describe.concurrent("overlap", () => {
  test("two plans that list the same files", async () => {
    const w = world();
    const [a, b] = [w.own("a", planned), w.own("b", planned)];
    await a.start();
    await b.start();
    await a.atGate();
    await b.atGate();
    expect(await list(w)).toEqual([
      "[a] running: task 1/2 (overlaps with b)",
      "[b] running: task 1/2 (overlaps with a)",
    ]);
    // No branch has part.txt yet: it is only in the plans.
    expect(overlapLines(await a.status())).toEqual([
      "Overlap: [b] also touches feature.txt, part.txt. Run one after the other: pause one until the other is merged, with: lazyass pause b",
    ]);

    await b.run("pause", "b");
    b.go();
    expect(await b.run("status", "b", "--wait")).toContain(
      "Overlap: [a] also touches feature.txt, part.txt. Run one after the other: leave b paused until the other is merged.",
    );
    expect(overlapLines(await a.status())[0]).toEndWith("leave b paused until the other is merged.");
  });

  test("changed branches without a plan, also of a paused, a waiting and a queued feature", async () => {
    const w = world();
    const paused = w.own("p", planned);
    await paused.start();
    await paused.atGate();
    await paused.run("pause", "p");
    paused.go();
    await paused.run("status", "p", "--wait");

    const waiting = w.own("q", { ...quick("feature.txt"), reply: ["question: Really?"] });
    await waiting.start();
    await waiting.atGate();
    await waiting.run("steer", "q", "hm?");
    waiting.go();
    expect(await waiting.run("status", "q", "--wait")).toStartWith("[q] waiting");

    const running = w.own("r", quick("feature.txt"));
    const others = [w.own("s", quick("s.txt")), w.own("t", quick("t.txt"))];
    for (const f of [running, ...others]) await f.start();
    for (const f of [running, ...others]) await f.atGate();
    expect(await paused.run("resume", "p")).toStartWith("[p] queued: ");

    expect(await line(w, "p")).toEndWith(" (overlaps with q, r)");
    expect(await line(w, "q")).toEndWith(" (overlaps with p, r)");
    expect(await line(w, "r")).toEndWith(" (overlaps with p, q)");
    // Nothing shared.
    expect(await line(w, "s")).not.toContain("overlaps");
    expect(await others[0]!.status()).not.toContain("Overlap:");
    expect(overlapLines(await running.status())).toEqual([
      "Overlap: [p] also touches feature.txt. Run one after the other: pause one until the other is merged, with: lazyass pause p",
      "Overlap: [q] also touches feature.txt. Run one after the other: pause one until the other is merged, with: lazyass pause q",
    ]);
  });

  test("not with another project, or with a done, stuck or cancelled feature", async () => {
    const w = world();
    const elsewhere = world();
    const no = { write: { "feature.txt": "no" }, commit: true };
    const done = w.own("done");
    await done.start();
    expect(await done.run("status", "done", "--wait")).toStartWith("[done] done");
    const stuck = w.own("stuck", { build: [no, no, no] });
    await stuck.start();
    expect(await stuck.run("status", "stuck", "--wait")).toStartWith("[stuck] stuck");
    const gone = w.own("gone", quick("feature.txt"));
    await gone.start();
    await gone.atGate();
    await gone.run("cancel", "gone");
    const other = w.own("other", quick("feature.txt"));
    await other.run("start", "--name", "other", "--project", elsewhere.project, "add the feature");
    const open = w.own("open", quick("feature.txt"));
    await open.start();
    await other.atGate();
    await open.atGate();

    const lines = await list(w);
    expect(lines).toHaveLength(5);
    expect(lines.join("\n")).not.toContain("overlaps");
    for (const f of [done, stuck, gone, other, open]) expect(await f.status()).not.toContain("Overlap:");
  });
});
