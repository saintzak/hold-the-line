import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import net from "node:net";
import WebSocket from "ws";

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Failed to allocate ephemeral port"));
        return;
      }
      const port = addr.port;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForServer(baseUrl, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/api/config/status`);
      if (res.ok) return;
    } catch {
      // Retry until wrangler dev is ready
    }
    await new Promise((r) => setTimeout(r, 350));
  }
  throw new Error(`wrangler dev did not become ready within ${timeoutMs}ms`);
}

function openWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages = [];
    ws.on("message", (raw) => {
      try {
        messages.push(JSON.parse(raw.toString()));
      } catch {
        // Ignore non-JSON frames
      }
    });
    ws.once("open", () => resolve({ ws, messages }));
    ws.once("error", reject);
  });
}

async function waitUntil(predicate, timeoutMs = 8000, label = "condition") {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function killProcessTree(child) {
  if (!child || !child.pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
      stdio: "ignore"
    });
  } else {
    child.kill("SIGKILL");
  }
}

async function main() {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsBase = `ws://127.0.0.1:${port}`;
  const npxCmd = process.platform === "win32" ? "npx.cmd" : "npx";

  const wrangler = spawn(
    npxCmd,
    ["wrangler", "dev", "--ip", "127.0.0.1", "--port", String(port)],
    {
      stdio: ["ignore", "pipe", "pipe"],
      shell: process.platform === "win32"
    }
  );

  let stderrLog = "";
  wrangler.stderr.on("data", (chunk) => {
    stderrLog += chunk.toString();
  });

  try {
    await waitForServer(baseUrl);

    // 1. Static SPA HTML served cleanly
    const rootRes = await fetch(`${baseUrl}/`);
    assert.equal(rootRes.status, 200);
    const html = await rootRes.text();
    assert.match(html, /<div id="root">/);

    // 2. Config status
    const cfgRes = await fetch(`${baseUrl}/api/config/status`);
    assert.equal(cfgRes.status, 200);
    const cfg = await cfgRes.json();
    assert.equal(cfg.simulatorReady, true);
    assert.equal(cfg.scenarios.length, 3);

    // 3. TwiML webhook returns ConversationRelay XML
    const twimlRes = await fetch(`${baseUrl}/api/twilio/voice`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        From: "+14155550199",
        To: "+14155550100",
        CallSid: "CA_E2E_SMOKE_01"
      }).toString()
    });
    assert.equal(twimlRes.status, 200);
    const twiml = await twimlRes.text();
    assert.match(twiml, /<ConversationRelay/);
    assert.match(twiml, /interruptible="speech"/);
    assert.match(twiml, /dtmfDetection="true"/);

    // 4. Outbound endpoint enforces access code and North American IRSF block
    const badOutboundRes = await fetch(`${baseUrl}/api/twilio/outbound`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        accessCode: "DISPATCH-2027",
        phoneNumber: "+19005550100"
      })
    });
    assert.equal(badOutboundRes.status, 400);

    // 5. Create session and run live Durable Object WebSocket ConversationRelay cycle
    const sessionRes = await fetch(`${baseUrl}/api/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenarioId: "grease-fire-oak", mode: "sim" })
    });
    assert.equal(sessionRes.status, 200);
    const { snapshot: created } = await sessionRes.json();
    const sessionCode = created.sessionCode;
    assert.ok(sessionCode && sessionCode.length === 4);

    const board = await openWs(
      `${wsBase}/ws/board?sessionCode=${encodeURIComponent(sessionCode)}`
    );
    const relay = await openWs(
      `${wsBase}/ws/relay?mode=sim&sessionCode=${encodeURIComponent(
        sessionCode
      )}&scenarioId=grease-fire-oak`
    );

    try {
      relay.ws.send(
        JSON.stringify({
          type: "setup",
          sessionId: "e2e-session",
          accountSid: "SIM",
          callSid: "SIM_CA_01",
          from: "sim:caller",
          to: "sim:cad",
          customParameters: {
            sessionCode,
            scenarioId: "grease-fire-oak",
            mode: "sim"
          }
        })
      );

      await waitUntil(
        () => relay.messages.some((m) => m.type === "text"),
        6000,
        "opening ConversationRelay text tokens"
      );

      // Interrupt mid-monologue
      relay.ws.send(
        JSON.stringify({
          type: "interrupt",
          utteranceUntilInterrupt: "Oh god please help me—",
          durationUntilInterruptMs: 2100
        })
      );

      await waitUntil(
        () =>
          board.messages.some(
            (m) =>
              m.type === "snapshot" &&
              m.snapshot.interruptCount === 1 &&
              m.snapshot.transcript[0]?.text === "Oh god please help me—"
          ),
        6000,
        "board interrupt truncation snapshot"
      );

      // Send dispatcher prompt unlocking location + safety + callback
      relay.ws.send(
        JSON.stringify({
          type: "prompt",
          voicePrompt:
            "What is your address and callback phone number? Do not pour water on grease—cover it with a lid!",
          last: true
        })
      );

      // Send DTMF 1 (Fire E-14)
      relay.ws.send(JSON.stringify({ type: "dtmf", digit: "1" }));

      await waitUntil(
        () =>
          board.messages.some(
            (m) =>
              m.type === "snapshot" &&
              m.snapshot.facts.location.unlocked &&
              m.snapshot.facts.safetyDirective.unlocked &&
              m.snapshot.facts.callback.unlocked &&
              m.snapshot.units.some(
                (u) => u.id === "E-14" && u.status !== "STATION"
              )
          ),
        6000,
        "facts unlocked and Engine E-14 en route"
      );

      // Verify persisted SQLite state via REST GET
      const getRes = await fetch(`${baseUrl}/api/session/${sessionCode}`);
      assert.equal(getRes.status, 200);
      const { snapshot: persisted } = await getRes.json();
      assert.equal(persisted.facts.location.unlocked, true);
      assert.equal(persisted.facts.safetyDirective.unlocked, true);
      assert.equal(persisted.interruptCount, 1);
      assert.equal(persisted.dtmfLog[0]?.digit, "1");
    } finally {
      board.ws.close();
      relay.ws.close();
    }

    console.log("ALL E2E CHECKS PASSED");
  } catch (err) {
    console.error("E2E FAILURE:", err);
    if (stderrLog) console.error("WRANGLER STDERR:\n", stderrLog);
    process.exitCode = 1;
  } finally {
    killProcessTree(wrangler);
  }
}

await main();
