// The only part that knows how to start a vendor's coding agent.
import type { Level } from "../config.ts";
import { isFlag, isNumber, isTable, isText } from "../guards.ts";
import { exec } from "../process.ts";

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

// The messages are those of https://code.claude.com/docs/en/errors#youve-hit-your-session-limit (2026-12-27):
//   You've hit your session limit · resets 3:45pm
//   You've hit your weekly limit · resets Mon 12:00am
// NOT confirmed against a real limited `claude -p` run: that the message is the JSON `result`, the date and
// "(Time/Zone)" forms, and the older "usage limit reached|<unix seconds>". Spend limits need the user, so they fail.
const LIMIT =
  /^\s*(?:You['’]ve hit your (?:(?:session|weekly|usage|Opus|Sonnet|Haiku|Fable) )?limit\b|Claude AI usage limit reached)/i;
const RESETS =
  /resets\s+(?:at\s+)?(?:(sun|mon|tue|wed|thu|fri|sat)[a-z]*,?\s+|(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{1,2}),?\s+(?:at\s+)?)?(\d{1,2})(?::(\d\d))?\s*([ap])m(?:\s*\(([^)]+)\))?/i;
const RETRY = 30 * 60_000;

/** A wall clock time in a zone, as an instant. */
function instant(wall: number, zone: string): number {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  });
  const shown = (t: number) => {
    const p = Object.fromEntries(format.formatToParts(t).map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year!, p.month! - 1, p.day, p.hour, p.minute);
  };
  const guess = wall - (shown(wall) - wall);
  return wall - (shown(guess) - guess); // twice, for a change of summer time in between
}

/** Nothing: not a usage limit. Otherwise when to try again. */
export function usageLimit(text: string, now = Date.now()): number | undefined {
  if (!LIMIT.test(text)) return;
  const epoch = /limit reached\|(\d{10})\b/.exec(text)?.[1];
  if (epoch) return Math.max(Number(epoch) * 1000, now + 60_000);
  const m = RESETS.exec(text);
  if (!m) return now + RETRY;
  const [, weekday, month, date, hour, minute, half, zone] = m;
  const tz = zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const hours = (Number(hour) % 12) + (half!.toLowerCase() === "p" ? 12 : 0);
  try {
    const today = new Date(now);
    for (let i = -2; i < 370; i++) {
      const day = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + i));
      const name = day.toUTCString().toLowerCase(); // "mon, 28 dec 2026 ..."
      if (weekday && !name.startsWith(weekday.toLowerCase())) continue;
      if (month && !(name.slice(8, 11) === month.toLowerCase() && day.getUTCDate() === Number(date))) continue;
      const at = instant(day.getTime() + (hours * 60 + Number(minute ?? 0)) * 60_000, tz);
      // Just past is this reset, not the one a day or a week later.
      if (at >= now - 10 * 60_000) return Math.max(at, now + 60_000);
    }
  } catch {
    // an unknown time zone
  }
  return now + RETRY;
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
