// The browser the Verifier uses: a small MCP server over stdio. It drives an installed Chromium and reaches only the
// app it was given.
//
//   bun browser.ts '{"url":"http://127.0.0.1:5173","hosts":[],"shots":"<folder>","profile":"<folder>"}'
//
// MCP: https://modelcontextprotocol.io/specification/2025-11-25
import { TOOLS } from "./browser-tools.ts";
import { openScreens } from "./screens.ts";

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

/** Throws unless a tool takes these arguments. */
function checkArguments({ name, inputSchema }: (typeof TOOLS)[number], args: object) {
  const { properties, required } = inputSchema as { properties: Record<string, { type: string }>; required: string[] };
  for (const [key, value] of Object.entries(args)) {
    const want = Object.hasOwn(properties, key) ? properties[key]!.type : undefined;
    if (!want) throw new Error(`${name} has no argument "${key}".`);
    if (want === "integer" ? !Number.isInteger(value) : typeof value !== want)
      throw new Error(`"${key}" must be of type ${want}.`);
  }
  for (const key of required) if (!Object.hasOwn(args, key)) throw new Error(`"${key}" is missing.`);
}

/** The answer to one message, or nothing for a notification. */
async function answer(m: any, call: ReturnType<typeof openScreens>["call"]): Promise<object | undefined> {
  if (m?.id === undefined) return;
  const reply = (result: object) => ({ jsonrpc: "2.0", id: m.id, result });
  const error = (code: number, message: string) => ({ jsonrpc: "2.0", id: m.id, error: { code, message } });
  if (m.method === "initialize") {
    const asked = m.params?.protocolVersion;
    return reply({
      protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
      capabilities: { tools: {} },
      serverInfo: { name: "lazyass-browser", version: "1" },
    });
  }
  if (m.method === "ping") return reply({});
  if (m.method === "tools/list") return reply({ tools: TOOLS });
  // Also `server/discover` of newer clients, which then fall back to `initialize`.
  if (m.method !== "tools/call") return error(-32601, `Unknown method ${m.method}`);
  const tool = TOOLS.find((t) => t.name === m.params?.name);
  if (!tool) return error(-32602, `Unknown tool: ${m.params?.name}`);
  const args = m.params.arguments ?? {};
  try {
    checkArguments(tool, args);
    return reply({ content: await call(tool.name, args), isError: false });
  } catch (e: any) {
    return reply({ content: [{ type: "text", text: e.message }], isError: true });
  }
}

if (import.meta.main) {
  const { call, close } = openScreens(JSON.parse(process.argv[2]!));
  let ending = false;
  const exit = () => {
    if (ending) return;
    ending = true;
    void close().finally(() => process.exit(0));
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, exit);
  process.stdout.on("error", exit);
  const write = (reply?: object) => reply && process.stdout.write(JSON.stringify(reply) + "\n");
  let queue: Promise<unknown> = Promise.resolve();
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    buffer += chunk;
    for (let at; (at = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(at + 1)) {
      let message: any;
      try {
        message = JSON.parse(buffer.slice(0, at));
      } catch {
        write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
        continue;
      }
      // Tool calls one at a time; a ping is answered while one runs.
      if (message?.method === "tools/call") queue = queue.then(() => answer(message, call).then(write, exit));
      else void answer(message, call).then(write);
    }
  });
  process.stdin.on("end", exit).on("close", exit);
}
