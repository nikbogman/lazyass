// Whether GitHub and the coding agent can be used. Only the state of the login leaves this file, never whose it is.
import { agentLogin, type Login } from "../agents/adapter.ts";
import { oneOf } from "../guards.ts";
import { exec } from "../process.ts";
import { home } from "../state.ts";

/** `gh auth status`. `reason`: what is wrong if it is not the login. `isSure`: false if gh didn't tell those two apart. */
export async function githubLogin(
  gh: string,
  o: { cwd: string; host?: string; timeoutMs: number },
): Promise<{ isIn: true } | { isIn: false; said: string; reason?: string; isSure: boolean }> {
  const host = o.host ? ["--hostname", o.host] : [];
  const status = (more: string[]) => exec([gh, "auth", "status", ...host, ...more], o);
  // Another account with an expired login is no problem. Older versions can't leave those out.
  let auth = await status(["--active"]);
  if (auth.err.includes("unknown flag")) auth = await status([]);
  if (auth.code === 0) return { isIn: true };
  // Without a connection the text says "The token is invalid". Only the JSON, which older versions don't have, says why.
  const why = await status(["--active", "--json", "hosts", "--jq", ".hosts[][].error // empty"]);
  const reason = why.out.includes("401 Unauthorized") ? "" : why.out.trim(); // for 401 the text is right
  return {
    isIn: false,
    said: auth.err.trim() || auth.out.trim() || `exit code ${auth.code}`,
    reason: (why.code === 0 && reason) || undefined,
    isSure: why.code === 0,
  };
}

const LIMIT_MS = 15_000;

async function github(): Promise<Login | undefined> {
  const gh = Bun.which("gh");
  if (!gh) return "not_installed";
  const login = await githubLogin(gh, { cwd: home(), timeoutMs: LIMIT_MS });
  if (login.isIn) return "connected";
  if (login.reason) return undefined;
  return login.isSure || /not logged in/i.test(login.said) ? "logged_out" : undefined;
}

export const isService = oneOf(["github", "claude"]);

/** Nothing: not known, because it could not be asked or gave no clear answer. */
export async function connection(of: "github" | "claude"): Promise<Login | undefined> {
  try {
    return await (of === "github" ? github() : agentLogin({ cwd: home(), timeoutMs: LIMIT_MS }));
  } catch {
    return undefined;
  }
}
