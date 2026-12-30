// What the Dispatcher writes for people: a title, and a question with answers to pick from.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";

import { checkSpec, parseQuestion } from "../src/agents/parse.ts";
import { serveApi } from "../src/api/server.ts";
import type { Thread } from "../src/api/types.ts";
import { PLAN } from "./fake.ts";
import { cleanup, until, world } from "./helpers.ts";

setDefaultTimeout(180_000);
const before = process.env.LAZYASS_HOME;
const servers: ReturnType<typeof serveApi>[] = [];
afterAll(async () => {
  await Promise.all(servers.map((s) => s.stop()));
  if (before === undefined) delete process.env.LAZYASS_HOME;
  else process.env.LAZYASS_HOME = before;
  cleanup();
});

/** What the pull request was called, each time its text was written. */
const prTitles = (w: ReturnType<typeof world>) =>
  w.gh().flatMap(({ args }) => (args.includes("--title") ? [args[args.indexOf("--title") + 1]] : []));

const STARS = `Can I turn your old ratings into stars?
143 films are rated 1 to 10, the other 69 have stars.

1. Turn them all into stars (recommended)
   Changes 143 saved films.
   Example: Night Ferry, 7 of 10, gets 3.5 stars.
2. Only convert while sorting
   Changes nothing saved.
3. Leave old films out
   143 films go to the end.`;
const OPTIONS = [
  {
    label: "Turn them all into stars",
    effect: "Changes 143 saved films.",
    example: "Night Ferry, 7 of 10, gets 3.5 stars.",
  },
  { label: "Only convert while sorting", effect: "Changes nothing saved." },
  { label: "Leave old films out", effect: "143 films go to the end." },
];

describe("the answers of a question", () => {
  test("are read from its text", () => {
    const why = "143 films are rated 1 to 10, the other 69 have stars.";
    const text = "Can I turn your old ratings into stars?";
    expect(parseQuestion(STARS)).toEqual({ text, why, options: OPTIONS });
    expect(parseQuestion(STARS.replaceAll("\n", "\r\n"))).toEqual({ text, why, options: OPTIONS });
    const short = "Which?\n1) Това (recommended)\n  Едно\n\n2) Онова\n  Друго";
    expect(parseQuestion(short)).toEqual({
      text: "Which?",
      why: undefined,
      options: [
        { label: "Това", effect: "Едно" },
        { label: "Онова", effect: "Друго" },
      ],
    });
    // A list in what was found is not the answers.
    const listed = STARS.replace("143 films are", "1. one\n2. two\n\n143 films are");
    expect(parseQuestion(listed)).toMatchObject({ why: `1. one\n2. two\n\n${why}`, options: OPTIONS });
  });

  test.each([
    ["**Turn them all into stars** (recommended)"],
    ["**Turn them all into stars (recommended)**"],
    ["**Turn them all into stars** **(recommended)**"],
    ["*Turn them all into stars* *(Recommended)*"],
  ])("lose the marks around them: %s", (first) => {
    const bold = STARS.replace("Turn them all into stars (recommended)", first);
    expect(parseQuestion(bold.replace("Only convert while sorting", "**Only convert while sorting**"))).toMatchObject({
      options: OPTIONS,
    });
  });

  test("may lead to something that starts with a number", () => {
    const text = STARS.replace("Changes nothing saved.", "3.5 stars stay\n   so.");
    expect(parseQuestion(text).options[1]?.effect).toBe("3.5 stars stay so.");
  });

  test.each([
    ["an indented answer", STARS.replace("3. Leave", " 3. Leave")],
    ["an indented answer in bold", STARS.replace("3. Leave", "   **3) Leave")],
    ["a list in what an answer leads to", STARS.replace("Changes nothing saved.", "Either:\n   1. one\n   2. two")],
    ["an indented recommendation after the answers", `${STARS}\n\n   Recommended: Leave old films out`],
    ["the same in bold", `${STARS}\n   **Recommended:** the second`],
    ["the second recommended with a full stop", STARS.replace("sorting", "sorting (recommended).")],
    ["the second recommended with a dash", STARS.replace("sorting", "sorting - recommended")],
    ["marks inside an answer", STARS.replace("Only convert", "**Only** convert")],
    ["an old one", "Delete the old scores too? Recommended: no"],
    ["empty", ""],
    ["no question", STARS.slice(STARS.indexOf("1. "))],
    ["one answer", STARS.slice(0, STARS.indexOf("\n2. "))],
    ["five answers", `${STARS}\n4. Four\n   x\n5. Five\n   x`],
    ["the second recommended", STARS.replace(" (recommended)", "").replace("sorting", "sorting (recommended)")],
    ["none recommended", STARS.replace(" (recommended)", "")],
    ["two recommended", STARS.replace("sorting", "sorting (recommended)")],
    ["wrong numbers", STARS.replace("3. Leave", "4. Leave")],
    ["the same answer twice", STARS.replace("Leave old films out", "only convert while sorting")],
    ["an answer that leads to nothing", STARS.replace("   Changes nothing saved.\n", "")],
    ["an empty example", STARS.replace("Night Ferry, 7 of 10, gets 3.5 stars.", "")],
    ["words after the answers", `${STARS}\nRecommended: the second`],
    ["a very long answer", STARS.replace("Leave old", "Leave ".repeat(100))],
    ["a line of spaces", STARS.replace("Leave old", `Leave${" ".repeat(200_000)}old`)],
    ["a very long effect", STARS.replace("143 films go", "x".repeat(500))],
    ["text that is turned around", STARS.replace("Leave old", "Leave \u202eold")],
  ])("%s: it is only text", (_, question) => {
    expect(parseQuestion(question)).toEqual({ text: question, options: [] });
  });
});

const specWith = (title: string) =>
  `## Request\nadd it\n\n## Recipe\nquick\n\n${title}## Goal\nx\n\n## Out of scope\ny\n\n## Assumptions\nNone\n\n## Done when\n- [ ] z\n`;

test("a title that is missing or can't be shown is no reason to refuse a spec", () => {
  const titleOf = (title: string) => {
    const out = checkSpec(specWith(title), "add it");
    expect(out).toMatchObject({ recipe: "quick" });
    return "title" in out ? out.title : undefined;
  };
  const good = ["Sort films by rating", "Филми по оценка", "映画を並べ替える", "Fix <b>bold</b> [x](https://a.b)"];
  for (const title of good) expect(titleOf(`## Title\n${title}\n\n`)).toBe(title);
  const bad = ["", "## Title\n\n", "## Title\nTwo\nlines\n\n", `## Title\n${"long ".repeat(100)}\n\n`];
  const hidden = ["## Title\n\u202eevil\n\n", "## Title\na\u200bb\n\n", "## Title\na\tb\n\n", "## Title\n---\n\n"];
  for (const title of [...bad, ...hidden]) expect([title, titleOf(title)]).toEqual([title, undefined]);
  // The user's own words are not the title.
  const theirs = specWith("").replaceAll("add it", "add it\n\n## Title\nMine");
  expect(checkSpec(theirs, "add it\n\n## Title\nMine")).toMatchObject({ recipe: "quick", title: undefined });
});

type World = ReturnType<typeof world>;
/** One world at a time: the server reads LAZYASS_HOME on each request. */
function serve(w: World) {
  process.env.LAZYASS_HOME = w.home;
  const server = serveApi({ port: 0 });
  servers.push(server);
  return async (name = "feat") => {
    const headers = { Authorization: `Bearer ${server.key}` };
    return (await (await fetch(`${server.url}/v1/threads/${name}`, { headers })).json()) as Thread;
  };
}
const status = async (w: World, ...args: string[]) => (await w.cli(["status", ...args])).out;

test("a question with answers: in the spec, in a reply, after the Planner, and about finished work", async () => {
  const again = STARS.replace("Can I turn", "Shall I turn");
  const w = world({
    scenario: {
      title: "Sort films by rating",
      question: STARS,
      dispatch: ["question", "question"],
      reply: [`question: ${again}`, "change", "change", `question: ${STARS}`, "answer: It stays."],
      plan: ["spec problem: the ratings are saved in two ways", PLAN],
      build: [
        { write: { "feature.txt": "done" }, commit: true },
        { write: { "part.txt": "x" }, commit: true },
      ],
    },
  });
  const thread = serve(w);
  const say = async (words: string) => {
    await w.cli(["steer", "feat", words]);
    return status(w, "feat", "--wait");
  };

  const asked = await w.feature("Let me sort films", ["--recipe", "feature"]);
  // Readable in a terminal: each answer on its own line. The list has only what is asked.
  expect(asked).toStartWith(`[feat] waiting for an answer: ${STARS}\n\nUsed: `);
  expect(await status(w)).toBe("[feat] waiting for an answer: Can I turn your old ratings into stars?");
  expect(w.state().question).toBe(STARS);
  const first = await thread();
  expect(first).toMatchObject({ name: "feat", title: "Sort films by rating" });
  expect(first.question).toMatchObject({ text: "Can I turn your old ratings into stars?", options: OPTIONS });

  await say("what do you mean?");
  const second = await thread();
  expect(second.question).toMatchObject({ text: "Shall I turn your old ratings into stars?", options: OPTIONS });
  expect(second.question?.message).toBe(second.messages[0]!.id);
  expect(second.messages[0]).toMatchObject({ question: STARS, reply: again });

  await say("Turn them all into stars\nbut keep the old ones"); // the Planner sends the spec back
  const third = await thread();
  expect(third.question).toMatchObject({ options: OPTIONS });
  expect(third.question?.message).toBeUndefined();
  const prompt = w.calls().findLast((c) => c.prompt.includes("## The new message")).prompt;
  expect(prompt).toContain("Turn them all into stars\nbut keep the old ones");
  expect(prompt).toContain("## Your open question to the user\nShall I turn");
  expect(prompt).toContain("## The title so far\nSort films by rating");

  expect(await say("Only convert while sorting")).toStartWith("[feat] done");
  expect(await say("and in gold?")).toStartWith("[feat] waiting for an answer: Can I turn");
  expect((await thread()).question).toMatchObject({ options: OPTIONS });
  expect(await say("no, leave it")).toStartWith("[feat] done");
  expect(w.remoteBranch()).toContain("lazyass/feat");
  expect(prTitles(w)).toEqual(["Sort films by rating"]);
});

test("a change may bring a new title, and a bad one leaves the old", async () => {
  const change = (title: string) => `## Change\nWill do.\n\n${specWith(`## Title\n${title}\n\n`)}`;
  const steps = [1, 2, 3].map((n) => ({ write: { "feature.txt": "done", [`${n}.txt`]: "x" }, commit: true }));
  const w = world({
    scenario: { title: "Old", reply: [change("New"), change("bad ".repeat(100))], build: steps },
  });
  const thread = serve(w);
  await w.cli(["start", "--name", "feat", "add it"]);
  expect(await status(w, "feat", "--wait")).toStartWith("[feat] done");
  const titles = [(await thread()).title];
  for (const words of ["one", "two"]) {
    await w.cli(["steer", "feat", words]);
    expect(await status(w, "feat", "--wait")).toStartWith("[feat] done");
    titles.push((await thread()).title);
  }
  expect(titles).toEqual(["Old", "New", "New"]);
  expect(prTitles(w)).toEqual(titles);
});

test("a question can't steer the terminal", async () => {
  const w = world({
    scenario: { dispatch: ["question"], question: `\u001b[2J${STARS}\u0007\u009b1m\r\n   and\tmore` },
  });
  const shown = await w.feature();
  expect(shown).toContain(`[2J${STARS} `);
  expect(shown).toContain("\n   and more\n");
  for (const out of [shown, await status(w)]) expect(out).not.toMatch(/[^\P{Cc}\n]/u);
});

test("the name stands in until there is a title, and for good without a usable one", async () => {
  const w = world({ scenario: { title: "Two\nlines", dispatch: [{ gate: "g", kind: "ok" }] } });
  const thread = serve(w);
  await w.cli(["start", "--name", "feat", "add the feature"]);
  await w.atGate("g");
  expect((await thread()).title).toBe("feat");
  w.go("g");
  await until(async () => (await thread()).status === "done");
  expect((await thread()).title).toBe("feat");
  expect(prTitles(w)).toEqual(["Add the feature"]); // its goal
});
