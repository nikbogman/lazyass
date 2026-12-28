// What GitHub says about a feature's pull request.
import { exec } from "../process.ts";

export async function pullRequest(cwd: string, url: string): Promise<{ state: string; head: string }> {
  const gh = Bun.which("gh");
  if (!gh) throw new Error("gh is not on PATH");
  const r = await exec([gh, "pr", "view", url, "--json", "state,headRefOid"], {
    cwd,
    timeoutMs: 180_000,
  });
  if (r.code !== 0) throw new Error(`gh pr view failed: ${r.err.trim() || r.out.trim()}`);
  let pr: unknown;
  try {
    pr = JSON.parse(r.out);
  } catch {
    // refused below
  }
  if (pr && typeof pr === "object" && "state" in pr && "headRefOid" in pr) {
    const { state, headRefOid: head } = pr;
    if (typeof state === "string" && typeof head === "string" && /^[0-9a-f]{40,64}$/.test(head)) return { state, head };
  }
  throw new Error("gh pr view gave no state and head commit");
}
