// Changing config.toml.
import { existsSync, lstatSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { ActionError } from "../errors.ts";
import { home } from "../paths.ts";
import { places } from "../run/queue.ts";
import { replaceFile } from "../state.ts";
import { refuse } from "./shared.ts";

/** How many features run at a time. Everything else in the file stays as it is, comments included. */
export function setPlaces(features: number) {
  if (!Number.isSafeInteger(features) || features < 1)
    throw new ActionError("invalid", "The number must be a whole number of 1 or more.");
  places(); // a file that is wrong already is refused, not replaced
  const link = join(home(), "config.toml");
  const there = existsSync(link);
  let file = link;
  // Not the real path of the file itself: Linux can't tell it while another change replaces the file.
  while (there && lstatSync(file).isSymbolicLink())
    file = resolve(realpathSync.native(dirname(file)), readlinkSync(file));
  const old = there ? readFileSync(file, "utf8") : "";
  // The file is right and holds nothing but this one number, so such a line can't be part of anything else.
  const line = /^(\s*(?:features|"features"|'features')[ \t]*=[ \t]*)[^\s#]+/m;
  const text = line.test(old)
    ? old.replace(line, (_, before: string) => `${before}${features}`)
    : `${old}${old && !old.endsWith("\n") ? "\n" : ""}features = ${features}\n`;
  const parsed: unknown = Bun.TOML.parse(text);
  if (!Bun.deepEquals(parsed, { features }))
    throw new ActionError("failed", `config.toml could not be changed. Set it there yourself: features = ${features}`, {
      full: `${link} could not be changed. Set it there yourself: features = ${features}`,
    });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, text);
    replaceFile(tmp, file);
  } catch (e) {
    refuse("failed", "config.toml could not be changed: another program may have it open. Try again in a moment.")(e);
  } finally {
    rmSync(tmp, { force: true });
  }
}
