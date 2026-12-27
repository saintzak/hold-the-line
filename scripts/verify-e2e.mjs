import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
    const rawMessages = [];
    const closeInfo = { closed: false, code: null, reason: "" };
    ws.on("message", (raw) => {
      const text = raw.toString();
      rawMessages.push(text);
      try {
        messages.push(JSON.parse(text));
      } catch {
        // Ignore non-JSON frames
      }
    });
    ws.on("close", (code, reason) => {
      closeInfo.closed = true;
      closeInfo.code = code;
      closeInfo.reason = reason.toString();
    });
    ws.once("open", () => resolve({ ws, messages, rawMessages, closeInfo }));
    ws.once("error", reject);
  });
}

function expectWsRejected(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once("open", () => {
      ws.close();
      reject(new Error(`Expected WebSocket connection to fail for ${url}`));
    });
    ws.once("unexpected-response", (_req, res) => {
      resolve(res.statusCode);
    });
    ws.once("error", () => resolve(403));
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

// The caller must hear what the line is, that speech is transcribed, and that
// staying means consent before `nextVerb` opens.
function assertFullNotice(xml, nextVerb, label) {
  const spoken = xml.slice(0, xml.indexOf(nextVerb));
  for (const phrase of [
    /This is not 911/,
    /training simulation with an AI caller/,
    /speech is turned into text/,
    /By staying on the line, you agree/
  ]) {
    assert.match(spoken, phrase, `${label} is missing its notice`);
  }
}

// wrangler's child processes hold the directory briefly after being killed.
async function removeTempDir(dir, timeoutMs = 15000) {
  const start = Date.now();
  for (;;) {
    try {
      await rm(dir, { recursive: true, force: true });
      return;
    } catch (err) {
      if (Date.now() - start > timeoutMs) {
        console.warn(`Could not remove ${dir}: ${err.code}`);
        return;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

async function main() {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsBase = `ws://127.0.0.1:${port}`;
  const persistDir = mkdtempSync(join(tmpdir(), "htl-e2e-"));
  const isolatedEnvPath = join(persistDir, "isolated.env");
  writeFileSync(
    isolatedEnvPath,
    [
      "TWILIO_ACCOUNT_SID=",
      "TWILIO_AUTH_TOKEN=",
      "TWILIO_PHONE_NUMBER=",
      "TWILIO_TWIML_APP_SID=",
      "TWILIO_API_KEY_SID=",
      "TWILIO_API_KEY_SECRET=",
      "GROQ_API_KEY=",
      "GEMINI_API_KEY=",
      "JUDGE_ACCESS_CODE=",
      "CALLER_HASH_SALT=",
      "OUTBOUND_ENABLED=false",
      "KILL_SWITCH=false"
    ].join("\n")
  );
  const npxCmd = process.platform === "win32" ? "npx.cmd" : "npx";

  const wrangler = spawn(
    npxCmd,
    [
      "wrangler",
      "dev",
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--persist-to",
      persistDir,
      "--env-file",
      isolatedEnvPath
    ],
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

    // 2. Config status & disabled defaults when unconfigured
    const cfgRes = await fetch(`${baseUrl}/api/config/status`);
    assert.equal(cfgRes.status, 200);
    const cfg = await cfgRes.json();
    assert.equal(cfg.simulatorReady, true);
    assert.equal(cfg.outboundEnabled, false);
    assert.equal(cfg.scenarios.length, 3);

    // 3. Guessable 4-char & unknown purged 24-char session IDs return 404 (including WS)
    const shortSessionRes = await fetch(`${baseUrl}/api/session/ABCD`);
    assert.equal(shortSessionRes.status, 404);
    const missingSessionRes = await fetch(`${baseUrl}/api/session/unknown-board-00000001`);
    assert.equal(missingSessionRes.status, 404);
    const missingBoardWsStatus = await expectWsRejected(
      `${wsBase}/ws/board?boardId=unknown-board-00000001`
    );
    assert.equal(missingBoardWsStatus, 404);

    // 4. Outbound and token endpoints return 503 when disabled/unconfigured
    const outboundOffRes = await fetch(`${baseUrl}/api/twilio/outbound`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        accessCode: "anything",
        phoneNumber: "+14155550199"
      })
    });
    assert.equal(outboundOffRes.status, 503);

    const tokenOffRes = await fetch(`${baseUrl}/api/twilio/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accessCode: "anything" })
    });
    assert.equal(tokenOffRes.status, 503);

    // 5. Direct PSTN TwiML webhook returns safety disclaimer + <Gather numDigits="1"> menu
    const twimlGatherRes = await fetch(`${baseUrl}/api/twilio/voice`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        From: "+14155550199",
        To: "+14155550100",
        CallSid: "CA_E2E_PSTN_01"
      }).toString()
    });
    assert.equal(twimlGatherRes.status, 200);
    const gatherXml = await twimlGatherRes.text();
    assert.match(gatherXml, /<Gather numDigits="1"/);
    assert.match(gatherXml, /This is not 911/);
    assert.match(gatherXml, /\/api\/twilio\/menu/);
    assert.match(gatherXml, /<Hangup\/>/);
    assertFullNotice(gatherXml, "<Gather", "inbound menu");

    // 5b. /api/twilio/menu Digits 1/2/3 return 3 distinct ElevenLabs voices, ring.mp3, and no welcomeGreeting
    const menuVoices = new Set();
    for (const [idx, digit] of ["1", "2", "3"].entries()) {
      const callSid = `CA_E2E_MENU_${idx + 1}`;
      const menuRes = await fetch(`${baseUrl}/api/twilio/menu`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          From: `+1415555010${idx + 1}`,
          To: "+14155550100",
          CallSid: callSid,
          Digits: digit
        }).toString()
      });
      assert.equal(menuRes.status, 200);
      const menuXml = await menuRes.text();
      assert.doesNotMatch(menuXml, /welcomeGreeting/);
      assert.match(menuXml, /interruptSensitivity="low"/);
      assert.match(menuXml, /echoPromptFiltering="true"/);
      assert.match(menuXml, /turnDetection="true"/);
      assert.match(menuXml, /\/audio\/ring\.mp3/);
      assert.match(menuXml, /<Parameter name="origin"/);
      const voiceMatch = /voice="([^"]+)"/.exec(menuXml);
      assert.ok(voiceMatch?.[1], `Menu digit ${digit} missing voice attribute`);
      menuVoices.add(voiceMatch[1]);
      // Release lease via /api/twilio/status so concurrent line slots remain clear
      const relRes = await fetch(`${baseUrl}/api/twilio/status`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          CallSid: callSid,
          CallStatus: "completed",
          CallDuration: "5"
        }).toString()
      });
      assert.equal(relRes.status, 204);
    }
    assert.equal(menuVoices.size, 3, `Expected 3 distinct voices, got ${menuVoices.size}`);

    // 5c. /api/twilio/connect-action parses HandoffData into Polly narrator debrief + post-call gather
    const handoffRes = await fetch(
      `${baseUrl}/api/twilio/connect-action?leaseId=CA_E2E_MENU_1`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          CallSid: "CA_E2E_MENU_1",
          CallDuration: "65",
          HandoffData: JSON.stringify({
            reason: "UNITS_ON_SCENE",
            scenarioId: "grease-fire-oak",
            mode: "pstn",
            grade: "A",
            score: 80,
            tip: "Confirm a callback number before ending the call."
          })
        }).toString()
      }
    );
    assert.equal(handoffRes.status, 200);
    const handoffXml = await handoffRes.text();
    assert.match(handoffXml, /voice="Polly\.Matthew-Neural"/);
    assert.match(handoffXml, /Grade A, 80 out of 100/);
    assert.match(handoffXml, /<Gather numDigits="1"/);
    assert.match(handoffXml, /\/api\/twilio\/post-call/);

    // 5d. /api/twilio/post-call Digits=2 advances to next scenario (bridge-collision-harbor)
    const postCallRes = await fetch(
      `${baseUrl}/api/twilio/post-call?scenarioId=grease-fire-oak&mode=pstn`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          From: "+14155550104",
          CallSid: "CA_E2E_POST_1",
          Digits: "2"
        }).toString()
      }
    );
    assert.equal(postCallRes.status, 200);
    const postCallXml = await postCallRes.text();
    assert.match(postCallXml, /bridge-collision-harbor/);
    assert.match(
      postCallXml.slice(0, postCallXml.indexOf("<ConversationRelay")),
      /AI simulation, not 911\. Your speech is still turned into text/
    );
    assert.match(postCallXml, /ZF6FPAbjXT4488VcRRnw-flash_v2_5-1\.15_0\.45_0\.80/);

    // 5e. /api/twilio/status returns 204
    const statusRes = await fetch(`${baseUrl}/api/twilio/status`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        CallSid: "CA_E2E_POST_1",
        CallStatus: "completed",
        CallDuration: "42"
      }).toString()
    });
    assert.equal(statusRes.status, 204);

    // 5f. A browser call skips the menu, so its own TwiML must speak the full notice first
    const webrtcSessionRes = await fetch(`${baseUrl}/api/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenarioId: "grease-fire-oak", mode: "sim" })
    });
    const { snapshot: webrtcBoard } = await webrtcSessionRes.json();
    const browserCallRes = await fetch(`${baseUrl}/api/twilio/voice`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        From: "client:e2e-judge",
        CallSid: "CA_E2E_WEBRTC_01",
        boardId: webrtcBoard.boardId
      }).toString()
    });
    assert.equal(browserCallRes.status, 200);
    const browserCallXml = await browserCallRes.text();
    assert.match(browserCallXml, /mode=webrtc/);
    assertFullNotice(browserCallXml, "<ConversationRelay", "browser call");
    await fetch(`${baseUrl}/api/twilio/status`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        CallSid: "CA_E2E_WEBRTC_01",
        CallStatus: "completed",
        CallDuration: "1"
      }).toString()
    });

    // 6. Create board session 1 and run full simulator relay lifecycle + single-relay replacement + reset end
    const sessionRes = await fetch(`${baseUrl}/api/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenarioId: "grease-fire-oak", mode: "sim" })
    });
    assert.equal(sessionRes.status, 200);
    const { snapshot: created } = await sessionRes.json();
    const boardId = created.boardId;
    assert.ok(boardId && boardId.length >= 16);
    assert.match(created.linkCode, /^\d{6}$/);

    const board = await openWs(
      `${wsBase}/ws/board?boardId=${encodeURIComponent(boardId)}`
    );
    const relay1 = await openWs(
      `${wsBase}/ws/relay?mode=sim&boardId=${encodeURIComponent(
        boardId
      )}&scenarioId=grease-fire-oak`
    );

    let relay2 = null;
    try {
      // Connecting a 2nd relay must supersede relay1 (send end + transition relay1 out of OPEN)
      relay2 = await openWs(
        `${wsBase}/ws/relay?mode=sim&boardId=${encodeURIComponent(
          boardId
        )}&scenarioId=grease-fire-oak`
      );
      await waitUntil(
        () =>
          relay1.messages.some(
            (m) => m.type === "end" && m.handoffData === "superseded"
          ) && relay1.ws.readyState !== WebSocket.OPEN,
        5000,
        "relay1 superseded and closing"
      );
      assert.notEqual(relay1.ws.readyState, WebSocket.OPEN);
      relay1.ws.terminate();

      // Ping auto-response must reply "pong" without waking full state
      board.ws.send("ping");
      await waitUntil(
        () => board.rawMessages.includes("pong"),
        4000,
        "board WebSocket ping/pong auto-response"
      );

      // Mode override attempt in sim setup payload must remain strictly "sim"
      relay2.ws.send(
        JSON.stringify({
          type: "setup",
          sessionId: "e2e-session",
          accountSid: "SIM",
          callSid: "SIM_CA_01",
          from: "sim:caller",
          to: "sim:cad",
          customParameters: {
            boardId,
            scenarioId: "grease-fire-oak",
            mode: "pstn",
            leaseId: "evil-lease-override"
          }
        })
      );

      await waitUntil(
        () => relay2.messages.some((m) => m.type === "text"),
        6000,
        "opening ConversationRelay text tokens"
      );

      await waitUntil(
        () =>
          board.messages.some(
            (m) =>
              m.type === "snapshot" &&
              m.snapshot.status === "ACTIVE" &&
              m.snapshot.mode === "sim"
          ),
        4000,
        "simulator mode cannot escalate to pstn via setup payload"
      );

      relay2.ws.send(
        JSON.stringify({
          type: "interrupt",
          utteranceUntilInterrupt: "Oh god please help me...",
          durationUntilInterruptMs: 2100
        })
      );

      await waitUntil(
        () =>
          board.messages.some(
            (m) =>
              m.type === "snapshot" &&
              m.snapshot.interruptCount === 1 &&
              m.snapshot.transcript[0]?.text === "Oh god please help me..."
          ),
        6000,
        "board interrupt truncation snapshot"
      );

      relay2.ws.send(
        JSON.stringify({
          type: "prompt",
          voicePrompt:
            "What is your address and callback phone number? Do not pour water on grease, cover it with a lid!",
          last: true
        })
      );

      relay2.ws.send(JSON.stringify({ type: "dtmf", digit: "1" }));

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

      const getRes = await fetch(`${baseUrl}/api/session/${boardId}`);
      assert.equal(getRes.status, 200);
      const { snapshot: persisted } = await getRes.json();
      assert.equal(persisted.facts.location.unlocked, true);
      assert.equal(persisted.facts.safetyDirective.unlocked, true);
      assert.equal(persisted.interruptCount, 1);
      assert.equal(persisted.dtmfLog[0]?.digit, "1");

      // Reset while ACTIVE must emit ConversationRelay {"type": "end"} to relay2
      board.ws.send(JSON.stringify({ type: "reset" }));
      await waitUntil(
        () => relay2.messages.some((m) => m.type === "end"),
        5000,
        "reset sends end frame to active relay"
      );
    } finally {
      board.ws.close();
      relay1.ws.close();
      relay2?.ws.close();
    }

    // 7. Create board session 2, switch to bridge scenario, link via 6-digit /api/twilio/link-board, and reject sim relay
    const s2Res = await fetch(`${baseUrl}/api/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenarioId: "grease-fire-oak", mode: "sim" })
    });
    assert.equal(s2Res.status, 200);
    const { snapshot: s2 } = await s2Res.json();

    const board2 = await openWs(
      `${wsBase}/ws/board?boardId=${encodeURIComponent(s2.boardId)}`
    );
    try {
      board2.ws.send(
        JSON.stringify({
          type: "select_scenario",
          scenarioId: "bridge-collision-harbor"
        })
      );
      await waitUntil(
        () =>
          board2.messages.some(
            (m) =>
              m.type === "snapshot" &&
              m.snapshot.scenarioId === "bridge-collision-harbor"
          ),
        5000,
        "board2 scenario selection"
      );

      const linkRes = await fetch(
        `${baseUrl}/api/twilio/link-board?leaseId=CA_E2E_PSTN_01`,
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            CallSid: "CA_E2E_PSTN_01",
            Digits: s2.linkCode
          }).toString()
        }
      );
      assert.equal(linkRes.status, 200);
      const relayXml = await linkRes.text();
      assert.match(relayXml, /<ConversationRelay/);
      assert.match(relayXml, /interruptible="speech"/);
      assert.match(relayXml, /interruptSensitivity="low"/);
      assert.match(relayXml, /echoPromptFiltering="true"/);
      assert.match(relayXml, /dtmfDetection="true"/);
      assert.match(relayXml, /bridge-collision-harbor/);
      assert.match(
        relayXml,
        /voice="ZF6FPAbjXT4488VcRRnw-flash_v2_5-1\.15_0\.45_0\.80"/
      );

      const simRejectedStatus = await expectWsRejected(
        `${wsBase}/ws/relay?mode=sim&boardId=${encodeURIComponent(s2.boardId)}`
      );
      assert.equal(simRejectedStatus, 403);

      // PSTN answering window: hold opening monologue until dispatcher speaks, ignoring early interrupt
      const pstnRelay = await openWs(
        `${wsBase}/ws/relay?mode=pstn&boardId=${encodeURIComponent(
          s2.boardId
        )}&origin=${encodeURIComponent(baseUrl)}`
      );
      try {
        pstnRelay.ws.send(
          JSON.stringify({
            type: "setup",
            sessionId: "e2e-pstn-session",
            accountSid: "AC_TEST",
            callSid: "CA_E2E_PSTN_01",
            from: "+14155550199",
            to: "+14155550100",
            customParameters: {
              boardId: s2.boardId,
              scenarioId: "bridge-collision-harbor",
              mode: "pstn",
              leaseId: "CA_E2E_PSTN_01",
              origin: baseUrl
            }
          })
        );
        await new Promise((r) => setTimeout(r, 350));
        assert.equal(
          pstnRelay.messages.some((m) => m.type === "text"),
          false,
          "PSTN relay should wait for dispatcher greeting before playing opening monologue"
        );
        pstnRelay.ws.send(
          JSON.stringify({
            type: "interrupt",
            utteranceUntilInterrupt: "",
            durationUntilInterruptMs: 120
          })
        );
        await new Promise((r) => setTimeout(r, 200));
        const midSnap = await (
          await fetch(`${baseUrl}/api/session/${s2.boardId}`)
        ).json();
        assert.equal(
          midSnap.snapshot.interruptCount,
          0,
          "Interrupt during openingPending window must be ignored"
        );
        pstnRelay.ws.send(
          JSON.stringify({
            type: "prompt",
            voicePrompt: "911, what is your emergency?",
            last: true
          })
        );
        await waitUntil(
          () => pstnRelay.messages.some((m) => m.type === "text"),
          5000,
          "PSTN opening monologue emitted after dispatcher answers"
        );
      } finally {
        pstnRelay.ws.close();
      }

      // Wrong 6-digit code plays "Board code not found" before connecting solo shift
      const badLinkRes = await fetch(
        `${baseUrl}/api/twilio/link-board?leaseId=CA_E2E_BAD_CODE`,
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            CallSid: "CA_E2E_BAD_CODE",
            Digits: "000000"
          }).toString()
        }
      );
      assert.equal(badLinkRes.status, 200);
      const badLinkXml = await badLinkRes.text();
      assert.match(badLinkXml, /Board code not found/);
      assert.match(badLinkXml, /<ConversationRelay/);
    } finally {
      board2.ws.close();
    }

    console.log("ALL BASE E2E CHECKS PASSED");
  } catch (err) {
    console.error("E2E FAILURE:", err);
    if (stderrLog) console.error("WRANGLER STDERR:\n", stderrLog);
    process.exitCode = 1;
  } finally {
    killProcessTree(wrangler);
    await removeTempDir(persistDir);
  }

  if (process.exitCode) return;

  // Concurrent auth throttling: 30 parallel wrong access codes must yield 10x 401 and 20x 429
  const authPort = await getFreePort();
  const authBaseUrl = `http://127.0.0.1:${authPort}`;
  const authPersistDir = mkdtempSync(join(tmpdir(), "htl-e2e-auth-"));
  const authEnvPath = join(authPersistDir, "isolated.env");
  writeFileSync(
    authEnvPath,
    [
      "TWILIO_ACCOUNT_SID=",
      "TWILIO_AUTH_TOKEN=",
      "TWILIO_PHONE_NUMBER=",
      "TWILIO_TWIML_APP_SID=",
      "TWILIO_API_KEY_SID=",
      "TWILIO_API_KEY_SECRET=",
      "GROQ_API_KEY=",
      "GEMINI_API_KEY=",
      "JUDGE_ACCESS_CODE=hold-line-test-secret-16",
      "CALLER_HASH_SALT=",
      "OUTBOUND_ENABLED=false",
      "KILL_SWITCH=false"
    ].join("\n")
  );
  const authWrangler = spawn(
    npxCmd,
    [
      "wrangler",
      "dev",
      "--ip",
      "127.0.0.1",
      "--port",
      String(authPort),
      "--persist-to",
      authPersistDir,
      "--env-file",
      authEnvPath
    ],
    {
      stdio: ["ignore", "pipe", "pipe"],
      shell: process.platform === "win32"
    }
  );
  let authStderr = "";
  authWrangler.stderr.on("data", (chunk) => {
    authStderr += chunk.toString();
  });

  try {
    await waitForServer(authBaseUrl);

    // 12 sequential valid-code requests must pass auth without tripping 10/15m IP cap (returns 503 for missing Twilio creds, never 429/401)
    for (let i = 0; i < 12; i++) {
      const okAuthRes = await fetch(`${authBaseUrl}/api/twilio/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accessCode: "hold-line-test-secret-16" })
      });
      assert.equal(
        okAuthRes.status,
        503,
        `Sequential valid auth attempt #${i + 1} should pass auth into 503 config check, got ${okAuthRes.status}`
      );
    }

    const responses = await Promise.all(
      Array.from({ length: 30 }, (_, idx) =>
        fetch(`${authBaseUrl}/api/twilio/token`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ accessCode: `wrong-code-attempt-${idx}` })
        })
      )
    );
    const statuses = responses.map((r) => r.status);
    const count401 = statuses.filter((s) => s === 401).length;
    const count429 = statuses.filter((s) => s === 429).length;
    assert.equal(count401, 10, `Expected 10x 401, got ${count401} (${statuses.join(",")})`);
    assert.equal(count429, 20, `Expected 20x 429, got ${count429} (${statuses.join(",")})`);
    console.log("ALL E2E CHECKS PASSED");
  } catch (err) {
    console.error("AUTH CONCURRENCY E2E FAILURE:", err);
    if (authStderr) console.error("AUTH WRANGLER STDERR:\n", authStderr);
    process.exitCode = 1;
  } finally {
    killProcessTree(authWrangler);
    await removeTempDir(authPersistDir);
  }
}

await main();
