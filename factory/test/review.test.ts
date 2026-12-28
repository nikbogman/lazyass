// The review and fix loop.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";

import { parseFindings } from "../src/agents/parse.ts";
import { cleanup, world } from "./helpers.ts";

setDefaultTimeout(180_000);
afterAll(cleanup);

const commit = (path: string, text = "x") => ({ write: { [path]: text }, commit: true });
const tasks = [commit("feature.txt", "done"), commit("part.txt")];
const blocking = (id: string, title = `problem ${id}`) =>
  `## Blocking ${id}: ${title}\nIn part.txt: wrong. It breaks the spec.\n`;
const note = (id: string, title: string, body = "Just so you know.") => `## Note ${id}: ${title}\n${body}\n`;
const run = (review: (string | null)[], build: object[] = tasks) =>
  world({ scenario: { dispatch: ["feature"], review, build } });
const of = (w: ReturnType<typeof world>, agent: string) => w.calls().filter((c) => c.agent === agent);

test("the findings format", () => {
  expect(parseFindings("No findings\n")).toEqual({ findings: [] });
  expect(parseFindings(blocking("B1") + note("N1", "naming"))).toMatchObject({
    findings: [
      { id: "B1", blocking: true },
      { id: "N1", blocking: false },
    ],
  });
  const bad = [
    "",
    "No findings.",
    "Looks good!\n" + blocking("B1"),
    "## Blocking N1: x\ny",
    "## Blocking: x\ny",
    "## Blocking B1: x\n",
    blocking("B1") + blocking("B1"),
    blocking("B1") + "## Summary\nfine",
  ];
  for (const text of bad) expect([text, "error" in parseFindings(text)]).toEqual([text, true]);
});

describe.concurrent("review", () => {
  test("a blocking finding goes to a strong Builder, the notes go to the pull request", async () => {
    const w = run(
      [
        blocking("B1", "part is empty") + note("N1", "naming", "old words") + note("N3", "fixed since"),
        note("N1", "naming", "new words") + note("N2", "a comment"),
      ],
      [...tasks, commit("part.txt", "fixed")],
    );
    expect(await w.feature()).toStartWith("[feat] done");

    expect(
      w
        .calls()
        .map((c) => c.agent)
        .slice(4),
    ).toEqual(["reviewer", "builder", "reviewer"]);
    const fix = of(w, "builder")[2];
    expect(fix.level).toBe("strong");
    expect(fix.prompt).toContain("### B1: part is empty");
    expect(fix.prompt).not.toContain("naming");
    const second = of(w, "reviewer")[1];
    expect(second.prompt).toContain("## Blocking findings of earlier rounds\n### B1: part is empty");
    expect(second.prompt).toContain("## Notes of the last round\n### N1: naming\nold words");
    const [pr] = w.gh();
    expect(pr.args).not.toContain("--draft");
    expect(pr.body).toContain("## Review\n2 review rounds.");
    expect(pr.body).toContain("## Notes from review\n### N1: naming\nnew words\n\n### N2: a comment");
    expect(pr.body).not.toContain("old words");
    expect(pr.body).not.toContain("fixed since");
    expect(pr.body).not.toContain("part is empty");
    expect(
      w
        .log()
        .filter((e) => e.agent)
        .map((e) => e.step)
        .slice(4),
    ).toEqual(["review, round 1", "fixing, round 1", "review, round 2"]);
  });

  test("the round limit is a draft pull request with the remaining findings", async () => {
    const w = run(
      ["B1", "B2", "B3", "B4", "B5"].map((id) => blocking(id)),
      [...tasks, ...[1, 2, 3, 4].map((n) => commit("part.txt", `${n}`))],
    );
    expect(await w.feature()).toStartWith("[feat] stuck: Still blocking after 5 review rounds: B5 problem B5");
    expect(of(w, "reviewer")).toHaveLength(5);
    expect(of(w, "builder")).toHaveLength(6);
    const [pr] = w.gh();
    expect(pr.args).toContain("--draft");
    expect(pr.body).toContain("## Remaining blocking findings\n### B5: problem B5");
    expect(pr.body).not.toContain("### B4");
    expect(pr.body).toContain("All passed.");
  });

  test("the same finding blocking in three reviews stops before the round limit", async () => {
    const w = run(
      [blocking("B1"), blocking("B1") + blocking("B2"), blocking("B1")],
      [...tasks, commit("part.txt", "1"), commit("part.txt", "2")],
    );
    expect(await w.feature()).toStartWith("[feat] stuck: The same finding was blocking in 3 reviews: B1");
    expect(of(w, "reviewer")).toHaveLength(3);
    expect(w.gh()[0].args).toContain("--draft");
  });

  test("invalid findings are retried once", async () => {
    const w = run(["looks fine to me"]);
    expect(await w.feature()).toStartWith("[feat] done");
    expect(of(w, "reviewer")[1].prompt).toContain("Your last findings.md was rejected");
  });

  test("invalid findings twice are a draft pull request", async () => {
    const w = run(["looks fine", null]);
    expect(await w.feature()).toStartWith("[feat] stuck: The Reviewer's findings.md was rejected twice.");
    expect(w.gh()[0].args).toContain("--draft");
  });

  test("a Builder rewriting the feature state has no effect", async () => {
    const tamper = {
      write: {
        "part.txt": "x",
        ".lazyass/spec.md": "TAMPERED spec",
        ".lazyass/plan.md": "## Files\n- a\n\n## Task 1: TAMPERED\nb",
        ".lazyass/findings.md": "No findings",
      },
      commit: false,
    };
    // The first Reviewer writes nothing: the planted "No findings" must not count.
    const w = run(
      [null, blocking("B1")],
      [{ ...tamper, write: { ...tamper.write, "feature.txt": "done" } }, tamper, tamper],
    );
    expect(await w.feature()).toStartWith("[feat] done");
    expect(of(w, "builder")).toHaveLength(3);
    expect(of(w, "reviewer")).toHaveLength(3);
    for (const call of w.calls()) expect(call.prompt).not.toContain("TAMPERED");
    expect(w.gh()[0].body).not.toContain("TAMPERED");
    expect(w.gh()[0].body).toContain("2. Add the second part");
  });

  test("a secret committed in a fix round is not pushed", async () => {
    const w = run([blocking("B1")], [...tasks, commit("secrets/key.txt", "k")]);
    expect(await w.feature()).toContain(
      "[feat] stuck: The Builder touched forbidden files: secrets/key.txt (off limits)",
    );
    expect(w.remoteBranch()).toBe("");
    expect(w.gh()).toHaveLength(0);
  });
});
