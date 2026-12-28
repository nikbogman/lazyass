// Where lazyass itself is.
import { dirname } from "node:path";

/** `factory/`: the code, `agents/` and `recipes/`. `skills/` is next to it, in the repo. */
export const ROOT = dirname(import.meta.dir);
export const REPO = dirname(ROOT);
