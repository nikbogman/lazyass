// `lazyass install`.
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { messageOf } from "../errors.ts";
import { REPO, ROOT } from "../paths.ts";

function link(name: string) {
  const src = join(REPO, "skills", name);
  const dest = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "skills", name);
  const there = lstatSync(dest, { throwIfNoEntry: false });
  if (there) {
    if (!there.isSymbolicLink() || !existsSync(dest) || realpathSync(dest) !== realpathSync(src))
      throw new Error(
        `${dest} already exists and is not this install's link. Remove it yourself, then run install again.`,
      );
    console.log(`Already installed: ${dest}`);
  } else {
    mkdirSync(dirname(dest), { recursive: true });
    symlinkSync(src, dest, "junction"); // a plain symlink outside Windows
    console.log(`Linked ${dest} -> ${src}`);
  }
}

/** Links the skills into Claude's folder. */
export function install() {
  const refused: string[] = [];
  for (const skill of readdirSync(join(REPO, "skills"), { withFileTypes: true })) {
    if (!skill.isDirectory()) continue;
    try {
      link(skill.name);
    } catch (e) {
      refused.push(messageOf(e));
    }
  }
  if (refused.length) throw new Error(refused.join("\n"));
  console.log(`To get \`lazyass\` on PATH, run \`bun link\` in ${ROOT}`);
}
