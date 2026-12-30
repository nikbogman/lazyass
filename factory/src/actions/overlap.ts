// Which unfinished features touch the same files. Only a warning for `status`: nothing waits or stops for it.
import { planPaths } from "../agents/parse.ts";
import { branchOf } from "../branch.ts";
import { gitTry, zlist } from "../git.ts";
import { covers } from "../patterns.ts";
import type { State } from "../state.ts";

export type Overlap = { other: State; files: string[] };

const isUnfinished = (s: State) => ["running", "queued", "paused", "waiting"].includes(s.status);

/** What the branch changed. Nothing on any trouble, such as a project folder that is gone: `status` must work. */
async function changed(s: State): Promise<string[]> {
  try {
    const args = ["diff", "-z", "--name-only", "--no-renames", s.baseSha, `refs/heads/${branchOf(s.name)}`, "--"];
    const r = await gitTry(s.project, args);
    return r.code === 0 ? zlist(r.out) : [];
  } catch {
    return [];
  }
}

const filesOf = async (s: State) => [
  ...new Set([...(s.plan ? planPaths(s.plan.text).files : []), ...(await changed(s))]),
];

/** What both touch: each entry of one that an entry of the other covers. */
function shared(a: string[], b: string[]): string[] {
  const coveredBy = (list: string[], by: string[]) => list.filter((path) => by.some((entry) => covers(entry, path)));
  return [...new Set([...coveredBy(a, b), ...coveredBy(b, a)])].sort();
}

/** For each feature with any: the other unfinished features of its project that share files with it. */
export async function overlaps(states: State[]): Promise<Map<string, Overlap[]>> {
  const open = states.filter(isUnfinished);
  const found = new Map<string, Overlap[]>();
  const add = (s: State, overlap: Overlap) => found.set(s.name, [...(found.get(s.name) ?? []), overlap]);
  for (const project of new Set(open.map((s) => s.project))) {
    const group = open.filter((s) => s.project === project);
    if (group.length < 2) continue;
    const touched = await Promise.all(group.map(async (s) => ({ s, files: await filesOf(s) })));
    for (const [i, a] of touched.entries())
      for (const b of touched.slice(i + 1)) {
        const files = shared(a.files, b.files);
        if (!files.length) continue;
        add(a.s, { other: b.s, files });
        add(b.s, { other: a.s, files });
      }
  }
  return found;
}
