// The only part that knows how to start a vendor's coding agent.
import type { Level } from "../config.ts";
import { isFlag, isNumber, isTable, isText } from "../guards.ts";
import { exec } from "../process.ts";
import { usageLimit } from "./usage-limit.ts";

export type Permissions = { tools: string[]; allow: string[]; deny: string[] };
/** An MCP server over stdio for this agent, and the tools of it that the agent may use. */
export type Mcp = { name: string; command: string[]; tools: string[] };
/** What an agent is doing, in kinds of our own. `path` and `command` are as the agent wrote them: untrusted. */
export type ToolCall =
  | { kind: "read" | "change"; path?: string }
  | { kind: "run"; command?: string }
  | { kind: "search" | "browse" | "other" };
export type Request = {
  /** Told of each tool call while the agent works. */
  onTool?: (call: ToolCall) => void;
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
  const server = mcp && { [mcp.name]: { type: "stdio", command, args, alwaysLoad: true } };
  const tools = mcp?.tools.map((t) => `mcp__${mcp.name}__${t}`) ?? [];
  return [
    ["-p"],
    ["--model", MODELS[level]],
    ["--effort", effort],
    ["--setting-sources", ""], // no user or project settings: only our rules apply
    ["--strict-mcp-config"],
    server ? ["--mcp-config", JSON.stringify({ mcpServers: server })] : [],
    ["--disable-slash-commands"],
    ["--no-session-persistence"],
    ["--permission-mode", "dontAsk"],
    ["--tools", p.tools.join(",")],
    ["--allowedTools", ...p.allow, ...tools],
    ["--disallowedTools", ...p.deny],
    ["--output-format", "stream-json"], // one line per event, so that tool calls are seen as they happen
    ["--verbose"], // which stream-json needs with -p
  ].flat();
}

function parsed(line: string): Record<string, unknown> | undefined {
  try {
    const v: unknown = JSON.parse(line);
    return isTable(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** The blocks of a message of the agent. */
function contentOf(event: Record<string, unknown> | undefined): Record<string, unknown>[] {
  if (event?.type !== "assistant" || !isTable(event.message) || !Array.isArray(event.message.content)) return [];
  return event.message.content.filter(isTable);
}

function toolCall(name: unknown, input: unknown): ToolCall {
  const given = isTable(input) ? input : {};
  const text = (v: unknown) => (isText(v) ? v : undefined);
  if (name === "Read") return { kind: "read", path: text(given.file_path) };
  if (name === "Edit" || name === "Write") return { kind: "change", path: text(given.file_path) };
  if (name === "Bash") return { kind: "run", command: text(given.command) };
  if (name === "Glob" || name === "Grep") return { kind: "search" };
  return { kind: isText(name) && name.startsWith("mcp__") ? "browse" : "other" };
}

/** The tool calls in one line of the CLI's `stream-json` output. */
export const toolCallsIn = (line: string): ToolCall[] =>
  contentOf(parsed(line)).flatMap((c) => (c.type === "tool_use" ? [toolCall(c.name, c.input)] : []));

/**
 * Whether a line that could not be read may be part of an event. A line that was cut off has its start, and the rest of
 * one has its end. An event may hold a file or what a check printed, and an error can reach the pull request.
 */
const isPartOfEvent = (line: string) => line.startsWith("{") || line.endsWith("}");

/** What a run of the CLI came to, from its `stream-json` output. */
export function claudeAnswer(run: { code: number; out: string; err: string }, level: Level): Response {
  let answer: Record<string, unknown> | undefined;
  /** Lines that are no events, nor part of one, such as an error in plain words. */
  const stray: string[] = [];
  /** What the CLI itself said in place of an answer of the model, such as that a limit is reached. */
  let said = "";
  for (const line of run.out.split("\n")) {
    const event = parsed(line);
    if (event?.type === "result") answer = event;
    else if (event?.type === "assistant" && event.error)
      said = contentOf(event)
        .map((c) => (isText(c.text) ? c.text : ""))
        .join("");
    else if (!event && !isPartOfEvent(line.trim())) stray.push(line);
  }
  if (!answer) {
    const why = run.err.trim() || stray.join("\n").trim() || said;
    const text = why.slice(-2000) || `claude exited with ${run.code}`;
    return { ok: false, text, resetsAt: usageLimit(text) ?? usageLimit(said), model: MODELS[level], denials: [] };
  }
  const { modelUsage, total_cost_usd: cost, permission_denials: denials } = answer;
  const ok = run.code === 0 && !answer.is_error;
  const text = [answer.result, answer.subtype].find(isText) ?? "";
  return {
    ok,
    text,
    resetsAt: ok ? undefined : usageLimit(text),
    model: (isTable(modelUsage) && Object.keys(modelUsage).join(",")) || MODELS[level],
    usage: answer.usage,
    costUsd: isNumber(cost) ? cost : undefined,
    denials: Array.isArray(denials) ? denials : [],
  };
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
    onLine: r.onTool && ((line) => toolCallsIn(line).forEach(r.onTool!)),
  });
  return claudeAnswer(run, r.level);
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
