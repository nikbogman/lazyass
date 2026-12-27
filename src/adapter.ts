// The only part that knows how to start a vendor's coding agent.
import { exec } from "./state.ts";

export type Level = "standard" | "strong" | "max";
export type Permissions = { tools: string[]; allow: string[]; deny: string[] };
export type Request = {
  agent: string;
  instructions: string;
  prompt: string;
  cwd: string;
  level: Level;
  effort: string;
  permissions: Permissions;
};
export type Response = { ok: boolean; text: string; model?: string; usage?: unknown; costUsd?: number; denials: unknown[] };
export type Adapter = (r: Request) => Promise<Response>;

const MODELS: Record<Level, string> = { standard: "sonnet", strong: "opus", max: "fable" };

export function claudeArgs(level: Level, effort: string, p: Permissions): string[] {
  return [
    "-p",
    "--model", MODELS[level],
    "--effort", effort,
    "--setting-sources", "", // no user or project settings: only our rules apply
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--no-session-persistence",
    "--permission-mode", "dontAsk",
    "--tools", p.tools.join(","),
    "--allowedTools", ...p.allow,
    "--disallowedTools", ...p.deny,
    "--output-format", "json",
  ];
}

const claude: Adapter = async (r) => {
  const bin = Bun.which("claude");
  if (!bin) return { ok: false, text: "The claude CLI is not on PATH.", denials: [] };
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.CLAUDECODE; // set when lazyass is started from inside a session
  const run = await exec([bin, ...claudeArgs(r.level, r.effort, r.permissions)], {
    cwd: r.cwd,
    input: `${r.instructions}\n\n${r.prompt}`,
    timeoutMs: 30 * 60_000,
    env,
  });
  try {
    const j = JSON.parse(run.out);
    return {
      ok: run.code === 0 && !j.is_error,
      text: String(j.result ?? j.subtype ?? ""),
      model: Object.keys(j.modelUsage ?? {}).join(",") || MODELS[r.level],
      usage: j.usage,
      costUsd: j.total_cost_usd,
      denials: j.permission_denials ?? [],
    };
  } catch {
    return { ok: false, text: (run.err || run.out).trim().slice(-2000) || `claude exited with ${run.code}`, model: MODELS[r.level], denials: [] };
  }
};

/** LAZYASS_ADAPTER=fake runs the script named by LAZYASS_FAKE instead of a real agent (for tests). */
export async function adapter(): Promise<Adapter> {
  const name = process.env.LAZYASS_ADAPTER || "claude";
  if (name === "claude") return claude;
  if (name === "fake") return (await import(process.env.LAZYASS_FAKE!)).default;
  throw new Error(`Unknown adapter "${name}".`);
}
