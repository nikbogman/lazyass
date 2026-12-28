// Holds the app of `verify.start` while it is checked: `bun keep-app.ts <log> <command>`.
// It stops the app's whole process tree when its stdin closes: when lazyass says so, or dies in any way.
import { openSync } from "node:fs";

import { killTree, shell } from "../process.ts";

const [log, command] = process.argv.slice(2);
const out = openSync(log!, "w");
const windows = process.platform === "win32";
// Elsewhere its own process group, which also holds what the command left in the background.
const app = Bun.spawn({ ...shell(command!), stdio: ["ignore", out, out], windowsHide: true, detached: !windows });
const group = () => {
  if (windows) return;
  try {
    process.kill(-app.pid, "SIGKILL");
  } catch {
    // already empty
  }
};
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await killTree(app.pid);
  group();
  process.exit(0);
}
void app.exited.then((code) => {
  if (stopping) return;
  group();
  process.exit(code);
});
const end = () => void stop();
process.stdin.on("end", end).on("close", end).on("error", end);
process.stdin.resume();
