import { existsSync } from "node:fs";
import { spawn } from "node:child_process";

const port = String(process.env.PORT || "8787");
const npxCmd = process.platform === "win32" ? "npx.cmd" : "npx";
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
  stdio: ["ignore", "pipe", "pipe"],
  shell: process.platform === "win32",
  env: { ...process.env, VITE_KEEP_DIST: "1" }
});
children.push(viteWatch);

let wranglerStarted = false;
let viteOutput = "";

function startWrangler() {
  if (wranglerStarted) return;
  wranglerStarted = true;
  const wranglerDev = spawn(
    npxCmd,
    ["wrangler", "dev", "--ip", "127.0.0.1", "--port", port],
    {
      stdio: "inherit",
      shell: process.platform === "win32"
    }
  );
  children.push(wranglerDev);
  wranglerDev.on("exit", (code) => shutdown(code ?? 0));
}

function handleViteChunk(chunk, targetStream) {
  const text = chunk.toString();
  targetStream.write(text);
  viteOutput += text;
  if (!wranglerStarted && /built in/i.test(viteOutput) && existsSync("dist/client/index.html")) {
    startWrangler();
  }
}

viteWatch.stdout.on("data", (chunk) => handleViteChunk(chunk, process.stdout));
viteWatch.stderr.on("data", (chunk) => handleViteChunk(chunk, process.stderr));
viteWatch.on("exit", (code) => {
  if (code && code !== 0) shutdown(code);
});

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
