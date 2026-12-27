import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.env.SCENARIO!;
const args = process.argv.slice(2);
const at = args.indexOf("--body-file");
appendFileSync(join(dir, "gh.jsonl"), JSON.stringify({ args, body: at < 0 ? undefined : readFileSync(args[at + 1]!, "utf8") }) + "\n");
if (existsSync(join(dir, "gh-fails"))) {
  console.error("gh: not logged in");
  process.exit(1);
}
if (args[1] === "create") console.log("https://github.example/pr/1");
