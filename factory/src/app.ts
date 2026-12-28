// Holds the app of `verify.start` while it is checked: `bun app.ts <log> <command>`.
// It stops the app's whole process tree when its stdin closes: when lazyass says so, or dies in any way.
import { spawn } from "node:child_process";
import { openSync } from "node:fs";

import { killTree } from "./state.ts";

const [log, command] = process.argv.slice(2);
const out = openSync(log!, "w");
const windows = process.platform === "win32";
// Elsewhere its own process group, which also holds what the command left in the background.
const app = spawn(command!, { shell: true, stdio: ["ignore", out, out], windowsHide: true, detached: !windows });
const group = () => {
  if (windows) return;
  try {
    process.kill(-app.pid!, "SIGKILL");
  } catch {}
};
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await killTree(app.pid!);
  group();
  process.exit(0);
}
app.on("exit", (code) => {
  if (stopping) return;
  group();
  process.exit(code ?? 1);
});
app.on("error", () => process.exit(1));
process.stdin.on("end", stop).on("close", stop).on("error", stop);
process.stdin.resume();
