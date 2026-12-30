import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.env.SCENARIO!;
const args = process.argv.slice(2);
// Not recorded: every start asks. "gh-auth" is what gh prints, "gh-auth-error" the reason in its JSON.
if (args[0] === "auth") {
  if (existsSync(join(dir, "gh-old")) && args.includes("--active")) {
    console.error("unknown flag: --active");
    process.exit(1);
  }
  const [text, reason] = [join(dir, "gh-auth"), join(dir, "gh-auth-error")];
  if (!existsSync(text)) process.exit(0);
  if (!args.includes("--json")) console.error(readFileSync(text, "utf8"));
  else if (existsSync(reason)) console.log(readFileSync(reason, "utf8"));
  process.exit(args.includes("--json") ? 0 : 1);
}
const at = args.indexOf("--body-file");
const noDrafts = existsSync(join(dir, "gh-no-drafts")); // as GitHub has none for some projects
const earlier = existsSync(join(dir, "gh.jsonl")) ? readFileSync(join(dir, "gh.jsonl"), "utf8").trim().split("\n") : [];
const published = earlier.some((l) => l.includes('"create"') && !(noDrafts && l.includes('"--draft"')));
appendFileSync(
  join(dir, "gh.jsonl"),
  JSON.stringify({ args, body: at < 0 ? undefined : readFileSync(args[at + 1]!, "utf8") }) + "\n",
);
if (existsSync(join(dir, "gh-fails"))) {
  console.error("gh: not logged in");
  process.exit(1);
}
if (args.includes("mergedAt") && existsSync(join(dir, "gh-time-fails"))) {
  console.error("gh: server error");
  process.exit(1);
}
if (noDrafts && (args.includes("--draft") || args.includes("--undo"))) {
  console.error("GraphQL: Draft pull requests are not supported in this repository. (createPullRequest)");
  process.exit(1);
}
// Asking about a pull request, not making one.
const query = ["isDraft", "state,headRefOid", "state,body,headRefOid", "baseRefName,mergeCommit", "mergedAt"].some(
  (fields) => args.includes(fields),
);
// No pull request can be made, and the branch has none. Asking about another one still works.
const making = (args[1] === "create" || args[1] === "view") && !query;
if (making && existsSync(join(dir, "gh-create-fails"))) {
  console.error("gh: server error");
  process.exit(1);
}
if (args[1] === "edit" && existsSync(join(dir, "gh-edit-fails"))) {
  console.error("gh: can't change the base");
  process.exit(1);
}
if (noDrafts && args[1] === "view" && !query && !published) {
  console.error("no pull requests found for branch");
  process.exit(1);
}
// The test holds the handover open here: at the call that "gh-gate" names, or where the pull request is made.
const ghGate = join(dir, "gh-gate");
if (existsSync(ghGate) && args[1] === (readFileSync(ghGate, "utf8") || "create")) {
  writeFileSync(join(dir, "at-gh"), "");
  while (existsSync(ghGate)) await Bun.sleep(50);
}
if (args[1] === "create" && published && !existsSync(join(dir, "gh-recreate"))) {
  console.error("a pull request for this branch already exists");
  process.exit(1);
}
// Text in "view-gate" is the end of the only url it holds.
const viewGate = join(dir, "view-gate");
if (args[1] === "view" && existsSync(viewGate) && args[2]?.endsWith(readFileSync(viewGate, "utf8"))) {
  writeFileSync(join(dir, "at-view"), "");
  while (existsSync(viewGate)) await Bun.sleep(50);
}
// What `gh pr view` answers to a query: pr-<n>.json for the url asked about, else pr.json.
const own = join(dir, `pr-${args[2]?.split("/").at(-1)}.json`);
const pr = existsSync(own) ? own : join(dir, "pr.json");
// "gh-number": the number of this feature's pull request.
const number = join(dir, "gh-number");
const url = `https://github.example/pr/${existsSync(number) ? readFileSync(number, "utf8").trim() : 1}`;
if (args.includes("isDraft")) {
  console.log(JSON.stringify({ isDraft: !noDrafts }));
  process.exit(0);
}
if (args.includes("state,body,headRefOid") && existsSync(join(dir, "gh-no-json"))) {
  console.log("hello");
  process.exit(0);
}
if (args.includes("state,body,headRefOid")) {
  const calls = readFileSync(join(dir, "gh.jsonl"), "utf8").trim().split("\n");
  const { body } = calls.map((l) => JSON.parse(l)).findLast((c) => c.body !== undefined);
  const { state, headRefOid } = existsSync(pr) ? JSON.parse(readFileSync(pr, "utf8")) : { state: "OPEN" };
  console.log(JSON.stringify({ state, body, headRefOid }));
  process.exit(0);
}
// One that was made here is open, unless the test says more.
if (query && published && !existsSync(pr)) console.log(JSON.stringify({ state: "OPEN", headRefOid: "0".repeat(40) }));
else if (query) console.log(readFileSync(pr, "utf8"));
else if (args[1] === "create" || args[1] === "view") console.log(url);
