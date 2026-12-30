// The only part that knows how to start a vendor's coding agent.
import type { Level } from "../config.ts";
import { isFlag, isNumber, isTable, isText } from "../guards.ts";
import { exec } from "../process.ts";
import { usageLimit } from "./usage-limit.ts";

export type Permissions = { tools: string[]; allow: string[]; deny: string[] };
/** An MCP server over stdio for this agent, and the tools of it that the agent may use. */
export type Mcp = { name: string; command: string[]; tools: string[] };
export type Request = {
  mcp?: Mcp;
  agent: string;
  instructions: string;
  prompt: string;
  cwd: string;
  level: Level;
  effort: string;
  permissions: Permissions;
};
export type Response = {
  ok: boolean;
  text: string;
  model?: string;
  usage?: unknown;
  costUsd?: number;
  denials: unknown[];
  resetsAt?: number;
};
type Adapter = (r: Request) => Promise<Response>;

const MODELS: Record<Level, string> = { standard: "sonnet", strong: "opus", max: "fable" };

export function claudeArgs(level: Level, effort: string, p: Permissions, mcp?: Mcp): string[] {
  // `--tools` covers only built-in tools, so these are named in the allow rules: mcp__<server>__<tool>.
  // `alwaysLoad` puts them in context at once; otherwise they are deferred behind tool search.
  const [command, ...args] = mcp?.command ?? [];
  const server = mcp
    ? [
        "--mcp-config",
        JSON.stringify({ mcpServers: { [mcp.name]: { type: "stdio", command, args, alwaysLoad: true } } }),
      ]
    : [];
  const tools = mcp?.tools.map((t) => `mcp__${mcp.name}__${t}`) ?? [];
  return [
    "-p",
    "--model",
    MODELS[level],
    "--effort",
    effort,
    "--setting-sources",
    "", // no user or project settings: only our rules apply
    "--strict-mcp-config",
    ...server,
    "--disable-slash-commands",
    "--no-session-persistence",
    "--permission-mode",
    "dontAsk",
    "--tools",
    p.tools.join(","),
    "--allowedTools",
    ...p.allow,
    ...tools,
    "--disallowedTools",
    ...p.deny,
    "--output-format",
    "json",
  ];
}

const claude: Adapter = async (r) => {
  const bin = Bun.which("claude");
  if (!bin) return { ok: false, text: "The claude CLI is not on PATH.", denials: [] };
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.CLAUDECODE; // set when lazyass is started from inside a session
  env.BASH_DEFAULT_TIMEOUT_MS = String(10 * 60_000); // else a check over 2 minutes goes on in the background
  const run = await exec([bin, ...claudeArgs(r.level, r.effort, r.permissions, r.mcp)], {
    cwd: r.cwd,
    input: `${r.instructions}\n\n${r.prompt}`,
    timeoutMs: 30 * 60_000,
    env,
  });
  let answer: unknown;
  try {
    answer = JSON.parse(run.out);
  } catch {
    // Not JSON: it failed before it got to an answer.
  }
  if (!isTable(answer)) {
    const text = (run.err || run.out).trim().slice(-2000) || `claude exited with ${run.code}`;
    return { ok: false, text, resetsAt: usageLimit(text), model: MODELS[r.level], denials: [] };
  }
  const { modelUsage, total_cost_usd: cost, permission_denials: denials } = answer;
  const ok = run.code === 0 && !answer.is_error;
  const text = [answer.result, answer.subtype].find(isText) ?? "";
  return {
    ok,
    text,
    resetsAt: ok ? undefined : usageLimit(text),
    model: (isTable(modelUsage) && Object.keys(modelUsage).join(",")) || MODELS[r.level],
    usage: answer.usage,
    costUsd: isNumber(cost) ? cost : undefined,
    denials: Array.isArray(denials) ? denials : [],
  };
};

export type Login = "connected" | "logged_out" | "not_installed";

/** Reads the login that is saved on this computer. Nothing is asked of a model. */
async function claudeLogin(o: { cwd: string; timeoutMs: number }): Promise<Login | undefined> {
  const bin = Bun.which("claude");
  if (!bin) return "not_installed";
  const { out } = await exec([bin, "auth", "status", "--json"], o);
  const answer: unknown = JSON.parse(out);
  if (!isTable(answer) || !isFlag(answer.loggedIn)) return undefined;
  return answer.loggedIn ? "connected" : "logged_out";
}

/** LAZYASS_ADAPTER=fake runs the script named by LAZYASS_FAKE instead of a real agent (for tests). */
export async function adapter(): Promise<Adapter> {
  const name = process.env.LAZYASS_ADAPTER || "claude";
  if (name === "claude") return claude;
  // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access -- a test's own module
  if (name === "fake") return (await import(process.env.LAZYASS_FAKE!)).default;
  throw new Error(`Unknown adapter "${name}".`);
}

/** Whether the agent can be used. Nothing: not known. */
export async function agentLogin(o: { cwd: string; timeoutMs: number }): Promise<Login | undefined> {
  return process.env.LAZYASS_ADAPTER === "fake" ? "connected" : claudeLogin(o);
}
