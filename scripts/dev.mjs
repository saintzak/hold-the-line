import { spawn, spawnSync } from "node:child_process";

const port = String(process.env.PORT || "8787");
const npxCmd = process.platform === "win32" ? "npx.cmd" : "npx";

const initialBuild = spawnSync(npxCmd, ["vite", "build"], {
  stdio: "inherit",
  shell: process.platform === "win32"
});
if (initialBuild.status !== 0) {
  process.exit(initialBuild.status ?? 1);
}

const children = [];

function shutdown(code = 0) {
  for (const child of children) {
    if (!child.killed) {
      child.kill();
    }
  }
  process.exit(code);
}

const viteWatch = spawn(npxCmd, ["vite", "build", "--watch"], {
  stdio: "inherit",
  shell: process.platform === "win32"
});
children.push(viteWatch);

const wranglerDev = spawn(npxCmd, ["wrangler", "dev", "--ip", "127.0.0.1", "--port", port], {
  stdio: "inherit",
  shell: process.platform === "win32"
});
children.push(wranglerDev);

wranglerDev.on("exit", (code) => shutdown(code ?? 0));
viteWatch.on("exit", (code) => {
  if (code && code !== 0) shutdown(code);
});

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
