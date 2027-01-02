// What agents write, and what the script accepts of it.
import {
  type Cause,
  type Finding,
  type Plan,
  type Recipe,
  RECIPES,
  type Removals,
  type State,
  type Visible,
} from "../state.ts";

export type Invalid = { error: string };
type Spec = { title?: string } & (
  { stop: string } | { spec: string; sections: Record<string, string>; recipe: Recipe; why: string }
);

/**
 * Whether a text can stand on a button or in a list: one line, not too long, and nothing in it that hides or reorders text.
 * The two characters that are let through join letters in some scripts, and emoji.
 */
const isLine = (text: string, max: number) =>
  text.length <= max && /[\p{L}\p{N}]/u.test(text) && !/[\p{Cc}\p{Zl}\p{Zp}]|(?![\u200c\u200d])\p{Cf}/u.test(text);

export function checkSpec(spec: string, request: string, forced?: Recipe): Invalid | Spec {
  const text = spec.replace(/\r\n/g, "\n");
  const start = /^## Request[ \t]*$/m.exec(text);
  // The last one: the user's words may contain headings of their own.
  const recipeAt = [...text.matchAll(/^## Recipe[ \t]*$/gm)].at(-1);
  if (!start || !recipeAt || recipeAt.index < start.index)
    return { error: "It needs the headings ## Request and ## Recipe." };
  const squash = (t: string) =>
    t
      .replace(/\r/g, "")
      .replace(/^[ \t]*>[ \t]?/gm, "")
      .replace(/\s+/g, " ")
      .trim();
  if (!squash(text.slice(start.index, recipeAt.index)).includes(squash(request)))
    return { error: "## Request must contain the original words exactly." };
  const sections: Record<string, string> = {};
  for (const part of text.slice(recipeAt.index).split(/^## /m).slice(1)) {
    const [title, ...body] = part.split("\n");
    sections[title!.trim()] = body.join("\n").trim();
  }
  // Only for people to read, so a bad one is no reason to refuse the spec.
  const title = isLine(sections["Title"] ?? "", 80) ? sections["Title"] : undefined;
  const verdict = sections["Recipe"] ?? "";
  if (/^(question|too big):\s*\S/i.test(verdict)) return { stop: verdict, title };
  const why = verdict.split("\n")[0]!.trim();
  const recipe = RECIPES.find((r) => new RegExp(`^${r}(?![\\w-])`, "i").test(why));
  if (!recipe)
    return {
      error: `## Recipe must start with ${RECIPES.map((r) => `"${r}"`).join(", ")}, "question:" or "too big:".`,
    };
  if (forced && recipe !== forced) return { error: `## Recipe must be "${forced}": that was chosen for this feature.` };
  for (const name of ["Goal", "Out of scope", "Assumptions", "Done when"])
    if (!sections[name]) return { error: `Section ## ${name} is missing or empty.` };
  if (!/^\s*- \[[ x]\] \S/m.test(sections["Done when"]!))
    return { error: '## Done when must be a checklist ("- [ ] ...").' };
  return { spec, sections, recipe, why, title };
}

/** What a feature's spec says, by heading. Without a usable one there is nothing. */
export function sectionsOf(s: Pick<State, "spec" | "request">): Record<string, string | undefined> {
  const out = checkSpec(s.spec ?? "", s.request);
  return "sections" in out ? out.sections : {};
}

/** The spec with a new line under `## Recipe`: the last one, as `checkSpec` reads it. */
export function withRecipe(spec: string, line: string): string {
  const heading = [...spec.matchAll(/^## Recipe[ \t]*$/gm)].at(-1)!;
  const start = heading.index + heading[0].length;
  const rest = spec.slice(start);
  const next = rest.search(/^## /m);
  return `${spec.slice(0, start)}\n${line}\n${next < 0 ? "" : `\n${rest.slice(next)}`}`;
}

/** The Builder's report that a quick is too big: `.lazyass/bigger.md`. */
export function parseBigger(report: string): Invalid | { why: string } {
  const why = /^bigger:[ \t]*(\S.*)$/.exec(report.trim())?.[1];
  return why
    ? { why }
    : { error: '`.lazyass/bigger.md` must be exactly one line: "bigger: <why>", or not be written at all.' };
}

type Reply =
  | { answer: string }
  | { question: string }
  | { ack: string; spec: string; stop: string }
  | { ack: string; spec: string; recipe: Recipe; why: string; title?: string; drop?: boolean };

/** The Dispatcher's answer to a message: `.lazyass/reply.md`. */
export function parseReply(reply: string, request: string, forced?: Recipe): Invalid | Reply {
  const text = reply.replace(/\r\n/g, "\n").trim();
  if (!text) return { error: "`.lazyass/reply.md` is missing or empty." };
  const [, kind, body] = /^## (Answer|Question|Change)[ \t]*\n\s*(\S[\s\S]*)$/.exec(text) ?? [];
  if (!body) return { error: "It must start with ## Answer, ## Change or ## Question, followed by text." };
  if (kind === "Answer") return { answer: body };
  if (kind === "Question") return { question: body };
  // The part about the current step may be missing or say anything: only a plain "stop" stops it.
  const form = /^(?!## )([^\n]+)\n\s*(?:## Current step[ \t]*\n((?:(?!## )[^\n]*\n)*))?(## Request[\s\S]*)$/;
  const [, ack, current, spec] = form.exec(body) ?? [];
  if (!spec) return { error: "After ## Change come one line of acknowledgement, then the whole spec from ## Request." };
  const checked = checkSpec(spec, request, forced);
  if ("error" in checked) return checked;
  if ("stop" in checked) {
    if (/^question:/i.test(checked.stop)) return { error: "To ask the user, write ## Question instead of a spec." };
    return { ack: ack!.trim(), spec, stop: checked.stop };
  }
  const drop = /^stop\.?$/i.test(current?.trim() ?? "") || undefined;
  return { ack: ack!.trim(), spec, recipe: checked.recipe, why: checked.why, title: checked.title, drop };
}

type Choice = { label: string; effect: string; example?: string };

const withoutStars = (text: string) => text.replace(/^(\*{1,3})([^*]+)\1$/, "$2").trim();

/** A line that is no part of what an answer leads to: the next answer, a list, or what is recommended after all. */
const STARTS_ANEW = /^[\s*_(]*(\d+[.)](?!\d)|recommend\w*[\s*_]*:)/i;

/** One answer of a question: "2. <answer>", then indented lines with what it leads to and maybe an example. */
function parseChoice(item: string, i: number): Choice | undefined {
  const [head = "", ...rest] = item.split("\n").filter((line) => line.trim());
  if (head.length > 200) return; // the pattern takes very long on a line of a million spaces
  const [, number, words = ""] = /^(\d+)[.)]\s+(.*)$/.exec(head) ?? [];
  const [, marked, mark] = /^(.*\S)\s+(\*{0,3}\(recommended\)\*{0,3})$/i.exec(withoutStars(words.trim())) ?? [];
  const label = withoutStars(marked ?? words.trim());
  // The first is the recommended one, and says so: else the page could recommend another one than the text does.
  if (Number(number) !== i + 1 || !!mark !== (i === 0) || !isLine(label, 100)) return;
  // The answer is sent as it is. One that is called recommended in another way may contradict the first.
  if (/\*|recommended/i.test(label)) return;
  if (rest.some((line) => !/^\s/.test(line) || STARTS_ANEW.test(line))) return;
  const [effect = "", example, ...more] = rest
    .map((line) => line.trim())
    .join(" ")
    .split(/(?:^|\s)Example:\s*/);
  if (more.length || !isLine(effect, 300) || (example !== undefined && !isLine(example, 300))) return;
  return { label, effect, example };
}

/**
 * The answers that a question of the Dispatcher offers, read from its text each time: 2 to 4 of them, at its end. A
 * question without any, or with something that can't be read as such, is only text.
 */
export function parseQuestion(question: string): { text: string; why?: string; options: Choice[] } {
  const asText = { text: question, options: [] };
  const lines = question.replace(/\r\n?/g, "\n").split("\n");
  const start = lines.findLastIndex((line) => /^1[.)]\s/.test(line));
  const [text = "", ...why] = lines.slice(0, Math.max(start, 0)).join("\n").trim().split("\n");
  if (!text) return asText;
  const items = lines
    .slice(start)
    .join("\n")
    .split(/^(?=\d+[.)]\s)/m);
  const options = items.flatMap((item, i) => parseChoice(item, i) ?? []);
  const isGood = options.length === items.length && options.length >= 2 && options.length <= 4;
  const areDifferent = new Set(options.map((o) => o.label.toLowerCase())).size === options.length;
  return isGood && areDifferent ? { text, why: why.join("\n").trim() || undefined, options } : asText;
}

/** Per line, whether it is in a code block. Nothing when a block is not closed. */
function inBlock(lines: string[], nested: boolean): boolean[] | undefined {
  const open: string[] = [];
  const inside = lines.map((line) => {
    const [, mark, rest] = /^\s*(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
    const last = open.at(-1);
    if (!mark) return !!last;
    if (!last || (nested && rest?.trim())) open.push(mark);
    // With text after it, such as "```ts", it is part of the block.
    else if (mark.startsWith(last) && !rest?.trim()) open.pop();
    return true;
  });
  return open.length ? undefined : inside;
}

/** Splits at "## " headings, except those inside code blocks. */
function split(text: string): Invalid | { head: string; parts: { title: string; body: string }[] } {
  const head: string[] = [];
  const parts: { title: string; lines: string[] }[] = [];
  const lines = text.split("\n");
  // As Markdown has it, else as agents often write it: a "```ts" in a block opens one in that block, with its own end.
  const inside = inBlock(lines, false) ?? inBlock(lines, true);
  if (!inside) return { error: "A code block is not closed." };
  for (const [i, line] of lines.entries()) {
    if (!inside[i] && line.startsWith("## ")) parts.push({ title: line.slice(3).trim(), lines: [] });
    else (parts.at(-1)?.lines ?? head).push(line);
  }
  // A "# " title above the first heading is harmless.
  return {
    head: head
      .filter((l) => !l.startsWith("# "))
      .join("\n")
      .trim(),
    parts: parts.map((p) => ({ title: p.title, body: p.lines.join("\n").trim() })),
  };
}

/** The texts of exactly these sections. `otherwise`: how the file starts when there is nothing to put in them. */
function exactly(text: string, titles: string[], otherwise: string): Invalid | string[] {
  const doc = split(text);
  if ("error" in doc) return doc;
  const list = titles.map((t) => `## ${t}`).join(", ");
  if (doc.head || doc.parts.map((p) => p.title).join() !== titles.join())
    return { error: `Write exactly the sections ${list}, in that order, or make the file "${otherwise}: ...".` };
  const empty = doc.parts.find((p) => !p.body);
  return empty ? { error: `Section ## ${empty.title} is empty.` } : doc.parts.map((p) => p.body);
}

/**
 * The paths a saved plan lists under `## Files` and `## Depends on`, one per list line. Read from its
 * text each time, so that plans saved by earlier versions have them too: without the second section.
 */
export function planPaths(plan: string): { files: string[]; depends: string[] } {
  const doc = split(plan.replace(/\r\n/g, "\n"));
  const listed = (title: string) => {
    const body = "error" in doc ? "" : (doc.parts.find((p) => p.title === title)?.body ?? "");
    return body.split("\n").flatMap((line) => {
      const [, quoted, word] = /^\s*(?:[-*]|\d+\.)\s+(?:`([^`]+)`|(\S+))/.exec(line) ?? [];
      const path = (quoted ?? word?.replace(/[:,]+$/, "") ?? "").replaceAll("\\", "/").replace(/^(\.\/)+/, "");
      return path && !/^none\.?$/i.test(path) ? [path] : [];
    });
  };
  return { files: listed("Files"), depends: listed("Depends on") };
}

/** The `## Visible` line, asked only of projects that can be checked in the app. */
function parseVisible(body: string): Invalid | Visible {
  const m = /^(yes|no):[ \t]*(\S.*)$/i.exec(body);
  return m
    ? { yes: m[1]!.toLowerCase() === "yes", why: m[2]! }
    : { error: '## Visible must be one line: "yes: <what to look at>" or "no: <why>".' };
}

export function parsePlan(plan: string, visible = false): Invalid | { problem: string } | Plan {
  const text = plan.replace(/\r\n/g, "\n").trim();
  if (!text) return { error: "`.lazyass/plan.md` is missing or empty." };
  const problem = /^spec problem:\s*(\S[\s\S]*)/i.exec(text)?.[1];
  if (problem) return { problem };
  const doc = split(text);
  if ("error" in doc) return doc;
  if (doc.head) return { error: "Nothing may come before ## Files." };
  const [files, ...rest] = doc.parts;
  if (files?.title !== "Files" || !/^\s*([-*]|\d+\.) \S/m.test(files.body))
    return { error: "It must start with ## Files and a list of files." };
  const depends = rest.shift();
  if (depends?.title !== "Depends on") return { error: "After ## Files comes ## Depends on." };
  if (!/^\s*([-*]|\d+\.) \S/m.test(depends.body) && !/^none\.?$/i.test(depends.body))
    return { error: '## Depends on must be a list of files, or "None".' };
  const part = visible ? rest.shift() : undefined;
  if (visible && part?.title !== "Visible") return { error: "After ## Depends on comes ## Visible." };
  const seen = part && parseVisible(part.body);
  if (seen && "error" in seen) return seen;
  if (!rest.length) return { error: "It has no tasks." };
  const tasks: string[] = [];
  for (const [i, part] of rest.entries()) {
    const title = new RegExp(`^Task ${i + 1}: (.+)$`).exec(part.title)?.[1];
    if (!title) return { error: `Expected "## Task ${i + 1}: <title>", found "## ${part.title}".` };
    if (!part.body) return { error: `Task ${i + 1} has no body.` };
    tasks.push(title);
  }
  return { text, tasks, visible: seen };
}

/** A revised plan keeps what is done, and has something left to build when everything was. */
export function parseRevisedPlan(s: State, plan: string): ReturnType<typeof parsePlan> {
  const out = parsePlan(plan, !!s.config.verify);
  if (!s.replan || !s.plan || !("tasks" in out)) return out;
  if (s.plan.tasks.slice(0, s.task).some((title, i) => out.tasks[i] !== title))
    return { error: `Tasks 1 to ${s.task} are done: keep them first, with the same titles.` };
  // Without one, nothing would run the checks on what the change leaves behind.
  if (out.tasks.length <= s.task)
    return {
      error: `Tasks 1 to ${s.task} are done. Add at least one after them: for the change, or to clean up what is no longer wanted and check the rest.`,
    };
  return out;
}

export function parseCause(cause: string, visible = false): Invalid | { notFound: string } | Cause {
  const text = cause.replace(/\r\n/g, "\n").trim();
  if (!text) return { error: "`.lazyass/cause.md` is missing or empty." };
  const notFound = /^not found:\s*(\S[\s\S]*)/i.exec(text)?.[1];
  if (notFound) return { notFound };
  const bodies = exactly(text, ["Cause", "Effect", "Test", "Shared by", ...(visible ? ["Visible"] : [])], "not found");
  if ("error" in bodies) return bodies;
  const [summary = "", , test = "", , toSee = ""] = bodies;
  if (!/[a-z_\])][^\s:]*:\d+/i.test(summary))
    return { error: '## Cause must name the file and line, such as "src/list.ts:12".' };
  const seen = visible ? parseVisible(toSee) : undefined;
  if (seen && "error" in seen) return seen;
  if (!/^no test\b/i.test(test)) return { text, summary, visible: seen };
  const noTest = /^no test:\s*(\S[\s\S]*)/i.exec(test)?.[1];
  return noTest ? { text, summary, noTest, visible: seen } : { error: '## Test must say why: "no test: <why>".' };
}

/** The Explorer's list for a cleanup: `.lazyass/removals.md`. */
export function parseRemovals(removals: string): Invalid | { nothing: string } | Removals {
  const text = removals.replace(/\r\n/g, "\n").trim();
  if (!text) return { error: "`.lazyass/removals.md` is missing or empty." };
  const nothing = /^nothing to remove:\s*(\S[\s\S]*)/i.exec(text)?.[1];
  if (nothing) return { nothing };
  const bodies = exactly(text, ["Remove", "Unsure", "Missing tests"], "nothing to remove");
  if ("error" in bodies) return bodies;
  const [remove = "", unsure = "", missing = ""] = bodies;
  // An item goes on until the next line that starts with "- ".
  if (!remove.startsWith("- ")) return { error: '## Remove must be a list of "- " items.' };
  const items = remove.split(/^(?=- )/m);
  const bad = items.find((item) => !/^- [^\n]+?:\s+(?!Tests:)\S[\s\S]*?\bTests:\s*\S/.test(item));
  if (bad)
    return {
      error: `Under ## Remove, "${bad.split("\n")[0]}" is not "- <place>: <what, and why it can go>. Tests: <...>".`,
    };
  const noTests = /^(?:- )?none:[ \t]*(\S.*)$/i.exec(missing)?.[1];
  if (!noTests && /^- (?!none[ \t]*(?::|$))\S/i.test(missing)) return { text, remove, unsure };
  return noTests
    ? { text, remove, unsure, noTests }
    : { error: '## Missing tests must be a list of "- " items, or one line "none: <why>".' };
}

type Verified = { notChecked: string } | { findings: Finding[]; tried: string; broken: string; untested: string };

/** The Verifier's report: `.lazyass/verified.md`. */
export function parseVerified(report: string): Invalid | Verified {
  const text = report.replace(/\r\n/g, "\n").trim();
  if (!text) return { error: "`.lazyass/verified.md` is missing or empty." };
  const notChecked = /^not checked:[ \t]*(\S.*)$/i.exec(text)?.[1];
  if (notChecked) return { notChecked };
  const doc = split(text);
  if ("error" in doc) return doc;
  const form =
    'Write ## Tried, then any "## Blocking V<n> (app|map): <title>", then ## Already broken and ## Not tested; or one line "not checked: <why>".';
  const [tried, ...rest] = doc.parts;
  const [broken, untested] = rest.splice(-2);
  if (doc.head || tried?.title !== "Tried" || broken?.title !== "Already broken" || untested?.title !== "Not tested")
    return { error: form };
  const empty = doc.parts.find((p) => !p.body);
  if (empty) return { error: `Section ## ${empty.title} is empty.` };
  const findings: Finding[] = [];
  for (const { title, body } of rest) {
    const m = /^Blocking (V[1-9]\d*) (\((?:app|map)\)): (.+)$/.exec(title);
    if (!m)
      return { error: `"## ${title}" is not "## Blocking V<n> (app): <title>" or "## Blocking V<n> (map): <title>".` };
    if (findings.some((f) => f.id === m[1])) return { error: `The id ${m[1]} is used twice.` };
    findings.push({ id: m[1]!, blocking: true, title: `${m[2]} ${m[3]}`, body });
  }
  return { findings, tried: tried.body, broken: broken.body, untested: untested.body };
}

const MAP_PARTS = ["Matches", "Map is wrong", "App is broken", "Not tested"];

/** The mapper's final message. What it says before the report is dropped. */
export function parseMapReport(message: string): Invalid | { report: string } {
  const text = message.replace(/\r\n/g, "\n").trim();
  const at = text.search(/^## Matches[ \t]*$/m);
  const doc = split(text.slice(Math.max(at, 0)));
  if (
    at < 0 ||
    "error" in doc ||
    doc.parts.map((p) => p.title).join() !== MAP_PARTS.join() ||
    doc.parts.some((p) => !p.body)
  )
    return {
      error: `The report needs exactly ${MAP_PARTS.map((p) => `## ${p}`).join(", ")}, in this order, each with a list or "None".`,
    };
  return { report: text.slice(at) };
}

export function parseFindings(findings: string): Invalid | { findings: Finding[] } {
  const text = findings.replace(/\r\n/g, "\n").trim();
  if (!text) return { error: "`.lazyass/findings.md` is missing or empty." };
  if (text === "No findings") return { findings: [] };
  const doc = split(text);
  if ("error" in doc) return doc;
  if (doc.head || !doc.parts.length)
    return { error: 'Write only "## Blocking B1: ..." and "## Note N1: ..." sections, or exactly "No findings".' };
  const out: Finding[] = [];
  for (const { title: heading, body } of doc.parts) {
    const m = /^(?:Blocking (B\d+)|Note (N\d+)): (.+)$/.exec(heading);
    if (!m) return { error: `"## ${heading}" is not "## Blocking B<n>: <title>" or "## Note N<n>: <title>".` };
    const id = (m[1] ?? m[2])!;
    if (out.some((f) => f.id === id)) return { error: `The id ${id} is used twice.` };
    if (!body) return { error: `${id} has no body.` };
    out.push({ id, blocking: !!m[1], title: m[3]!, body });
  }
  return { findings: out };
}
