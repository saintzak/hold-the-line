import { spawn, spawnSync } from "node:child_process";

const isWin = process.platform === "win32";
const port = String(process.env.PORT || "8787");
const forceDirect = process.env.NO_PORTLESS === "1";

let usePortless = false;
if (!forceDirect) {
  const probe = spawnSync(isWin ? "portless.cmd" : "portless", ["--version"], {
    stdio: "ignore",
    shell: isWin
  });
  usePortless = probe.status === 0;
}

if (!usePortless) {
  console.log(
    `Starting local server directly at http://127.0.0.1:${port} (portless not installed).`
  );
}

const child = usePortless
  ? spawn(
      isWin ? "portless.cmd" : "portless",
      ["hold-the-line", "node", "scripts/dev.mjs"],
      {
        stdio: "inherit",
        shell: isWin
      }
    )
  : spawn(process.execPath, ["scripts/dev.mjs"], {
      stdio: "inherit"
    });

function forwardSignal(signal) {
  if (!child.killed) {
    child.kill(signal);
  }
}

process.on("SIGINT", () => forwardSignal("SIGINT"));
process.on("SIGTERM", () => forwardSignal("SIGTERM"));

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
