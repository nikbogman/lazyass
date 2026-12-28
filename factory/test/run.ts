// Runs all tests as fast as this computer can. They start git thousands of times, which is about ten times slower
// on Windows than in WSL. Linux skips the tests that need Windows or a browser; GitHub runs those on a pull request.
const factory = `${import.meta.dir}/..`;
const PATH = 'PATH="$HOME/.bun/bin:$PATH"'; // the tests start bun by its name too
const wsl = (line: string) => ["wsl.exe", "--cd", factory, "-e", "sh", "-c", line];

const linux =
  process.platform === "win32" &&
  Bun.which("wsl.exe") !== null &&
  Bun.spawnSync(wsl(`${PATH}; command -v bun`), { stdout: "ignore", stderr: "ignore" }).exitCode === 0;
console.log(linux ? "Testing in WSL." : "Testing on this system.");
const cmd = linux
  ? wsl(`export ${PATH}; exec bun test --parallel=4 . ../skills`)
  : [process.execPath, "test", "--parallel=2", ".", "../skills"];
process.exitCode = await Bun.spawn(cmd, { cwd: factory, stdio: ["ignore", "inherit", "inherit"] }).exited;
