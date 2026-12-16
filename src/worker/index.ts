import type {
  ConfigStatusResponse,
  ScenarioId,
  SessionMode
} from "../shared/protocol";
import { BudgetGuardDO, type AppEnv } from "./budget-guard-do";
import { CallSessionDO } from "./call-session-do";
import { getScenario, SCENARIO_SUMMARIES } from "./scenarios";
import {
  escapeXml,
  hashCallerId,
  isAllowedNorthAmericanNumber,
  mintTwilioVoiceAccessToken,
  validateTwilioSignature
} from "./twilio-security";

export { BudgetGuardDO, CallSessionDO };

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function generateSessionCode(length = 4): string {
  const randomBytes = new Uint8Array(length);
  crypto.getRandomValues(randomBytes);
  let out = "";
  for (const byte of randomBytes) {
    out += CODE_ALPHABET[byte % CODE_ALPHABET.length] ?? "X";
  }
  return out;
}

function timingSafeTextEqual(a: string, b: string): boolean {
  const aBytes = new TextEncoder().encode(a);
  const bBytes = new TextEncoder().encode(b);
  if (aBytes.length !== bBytes.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < aBytes.length; i++) {
    diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0);
  }
  return diff === 0;
}

function parseFormEncoded(rawBody: string): Record<string, string> {
  const out: Record<string, string> = {};
  const params = new URLSearchParams(rawBody);
  for (const [k, v] of params.entries()) {
    out[k] = v;
  }
  return out;
}

function xmlResponse(xml: string, status = 200): Response {
  return new Response(xml, {
    status,
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

function buildDegradedTwiml(message: string): Response {
  return xmlResponse(
    `<?xml version="1.0" encoding="UTF-8"?><Response><Say>${escapeXml(
      message
    )}</Say><Hangup/></Response>`
  );
}

function resolvePublicOrigin(request: Request): {
  httpOrigin: string;
  wsOrigin: string;
} {
  const url = new URL(request.url);
  const proto =
    request.headers.get("X-Forwarded-Proto") ||
    url.protocol.replace(":", "") ||
    "https";
  const host = request.headers.get("Host") || url.host;
  const httpOrigin = `${proto}://${host}`;
  const wsProto = proto === "https" ? "wss" : "ws";
  const wsOrigin = `${wsProto}://${host}`;
  return { httpOrigin, wsOrigin };
}

function maskDisplayNumber(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  return trimmed;
}

function getBudgetGuardStub(env: AppEnv): DurableObjectStub<BudgetGuardDO> {
  return env.BUDGET_GUARD_DO.getByName("global-budget-guard");
}

function getSessionStub(env: AppEnv, sessionCode: string): DurableObjectStub {
  return env.CALL_SESSION_DO.getByName(`session-${sessionCode.toUpperCase()}`);
}

function buildConfigStatus(env: AppEnv): ConfigStatusResponse {
  const pstnConfigured = Boolean(
    env.TWILIO_ACCOUNT_SID?.trim() &&
      env.TWILIO_AUTH_TOKEN?.trim() &&
      env.TWILIO_PHONE_NUMBER?.trim()
  );
  const webrtcConfigured = Boolean(
    pstnConfigured &&
      env.TWILIO_API_KEY_SID?.trim() &&
      env.TWILIO_API_KEY_SECRET?.trim() &&
      env.TWILIO_TWIML_APP_SID?.trim()
  );
  const llmProvider = env.GROQ_API_KEY?.trim()
    ? "groq"
    : env.GEMINI_API_KEY?.trim()
      ? "gemini"
      : "scripted-fallback";

  return {
    simulatorReady: true,
    pstnConfigured,
    webrtcConfigured,
    outboundConfigured: pstnConfigured,
    llmProvider,
    killSwitchActive: env.KILL_SWITCH === "true",
    phoneNumberDisplay: maskDisplayNumber(env.TWILIO_PHONE_NUMBER),
    scenarios: SCENARIO_SUMMARIES
  };
}

export default {
  async fetch(
    request: Request,
    env: AppEnv,
    _ctx: ExecutionContext
  ): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/api/config/status") {
      return Response.json(buildConfigStatus(env));
    }

    if (request.method === "POST" && url.pathname === "/api/session") {
      const body = (await request.json().catch(() => ({}))) as {
        scenarioId?: ScenarioId;
        mode?: SessionMode;
      };
      const sessionCode = generateSessionCode(4);
      const scenarioId = getScenario(body.scenarioId).id;
      const mode: SessionMode = body.mode ?? "sim";
      const stub = getSessionStub(env, sessionCode);
      const initUrl = new URL(request.url);
      initUrl.pathname = "/init";
      initUrl.searchParams.set("sessionCode", sessionCode);
      return stub.fetch(
        new Request(initUrl.toString(), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ scenarioId, mode })
        })
      );
    }

    const sessionMatch = /^\/api\/session\/([A-Za-z0-9_-]{2,16})$/.exec(
      url.pathname
    );
    if (request.method === "GET" && sessionMatch?.[1]) {
      const sessionCode = sessionMatch[1].toUpperCase();
      const stub = getSessionStub(env, sessionCode);
      const target = new URL(request.url);
      target.searchParams.set("sessionCode", sessionCode);
      return stub.fetch(new Request(target.toString(), { method: "GET" }));
    }

    const armPstnMatch = /^\/api\/session\/([A-Za-z0-9_-]{2,16})\/arm-pstn$/.exec(
      url.pathname
    );
    if (request.method === "POST" && armPstnMatch?.[1]) {
      const sessionCode = armPstnMatch[1].toUpperCase();
      const guard = getBudgetGuardStub(env);
      await guard.registerPendingPstnSession(sessionCode);
      return Response.json({ armed: true, sessionCode, ttlSeconds: 300 });
    }

    if (request.method === "POST" && url.pathname === "/api/twilio/voice") {
      const rawBody = await request.text();
      const formParams = parseFormEncoded(rawBody);
      const authToken = env.TWILIO_AUTH_TOKEN?.trim();

      if (authToken) {
        const sig = request.headers.get("X-Twilio-Signature");
        const { httpOrigin } = resolvePublicOrigin(request);
        const signedUrl = `${httpOrigin}${url.pathname}${url.search}`;
        const valid = await validateTwilioSignature(
          authToken,
          sig,
          signedUrl,
          formParams
        );
        if (!valid) {
          return new Response("Invalid Twilio signature", { status: 403 });
        }
      }

      const guard = getBudgetGuardStub(env);
      const fromNumber = formParams.From || "anonymous";
      const salt = env.CALLER_HASH_SALT?.trim() || "hold-the-line-default-salt";
      const callerHash = await hashCallerId(fromNumber, salt);
      const permit = await guard.checkAndRecordInbound(callerHash);

      if (!permit.allowed) {
        return buildDegradedTwiml(
          permit.reason ||
            "Simulation line unavailable. Please watch the public demo video or test in simulator mode."
        );
      }

      const requestedCode = (
        url.searchParams.get("sessionCode") ||
        formParams.sessionCode ||
        permit.linkedSessionCode ||
        generateSessionCode(4)
      ).toUpperCase();
      const explicitScenario =
        url.searchParams.get("scenarioId") || formParams.scenarioId;
      const modeParam = (url.searchParams.get("mode") ||
        (fromNumber.startsWith("client:") ? "webrtc" : "pstn")) as SessionMode;

      const sessionStub = getSessionStub(env, requestedCode);
      const initUrl = new URL(request.url);
      initUrl.pathname = "/init";
      initUrl.searchParams.set("sessionCode", requestedCode);
      const initRes = await sessionStub.fetch(
        new Request(initUrl.toString(), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            scenarioId: explicitScenario ? getScenario(explicitScenario).id : undefined,
            mode: modeParam
          })
        })
      );
      const initData = (await initRes.json()) as {
        snapshot: { scenarioId: ScenarioId };
      };
      const requestedScenario = getScenario(initData.snapshot.scenarioId);

      const { httpOrigin, wsOrigin } = resolvePublicOrigin(request);
      const relayUrl = `${wsOrigin}/ws/relay?mode=${encodeURIComponent(
        modeParam
      )}&sessionCode=${encodeURIComponent(requestedCode)}`;
      const actionUrl = `${httpOrigin}/api/twilio/connect-action`;
      const greeting =
        "Hold the Line dispatch simulation connected. Automated role-play caller incoming.";

      const twiml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect action="${escapeXml(actionUrl)}">
    <ConversationRelay url="${escapeXml(relayUrl)}" welcomeGreeting="${escapeXml(
      greeting
    )}" welcomeGreetingInterruptible="any" interruptible="speech" dtmfDetection="true" ttsProvider="ElevenLabs" hints="${escapeXml(
      requestedScenario.sttHints
    )}">
      <Parameter name="sessionCode" value="${escapeXml(requestedCode)}" />
      <Parameter name="scenarioId" value="${escapeXml(requestedScenario.id)}" />
      <Parameter name="mode" value="${escapeXml(modeParam)}" />
    </ConversationRelay>
  </Connect>
</Response>`;

      return xmlResponse(twiml);
    }

    if (
      request.method === "POST" &&
      url.pathname === "/api/twilio/connect-action"
    ) {
      const rawBody = await request.text();
      const formParams = parseFormEncoded(rawBody);
      const authToken = env.TWILIO_AUTH_TOKEN?.trim();
      if (authToken) {
        const sig = request.headers.get("X-Twilio-Signature");
        const { httpOrigin } = resolvePublicOrigin(request);
        const signedUrl = `${httpOrigin}${url.pathname}${url.search}`;
        const valid = await validateTwilioSignature(
          authToken,
          sig,
          signedUrl,
          formParams
        );
        if (!valid) {
          return new Response("Invalid Twilio signature", { status: 403 });
        }
      }

      return xmlResponse(
        `<?xml version="1.0" encoding="UTF-8"?><Response><Say>Simulation line disconnected. Review your timestamped debrief on the dispatch board.</Say><Hangup/></Response>`
      );
    }

    if (request.method === "POST" && url.pathname === "/api/twilio/token") {
      const body = (await request.json().catch(() => ({}))) as {
        accessCode?: string;
        sessionCode?: string;
      };
      const expectedCode = env.JUDGE_ACCESS_CODE?.trim() || "DISPATCH-2027";
      const suppliedCode = body.accessCode?.trim() || "";
      if (!timingSafeTextEqual(suppliedCode, expectedCode)) {
        return Response.json(
          { error: "Invalid judge access code." },
          { status: 401 }
        );
      }

      const accountSid = env.TWILIO_ACCOUNT_SID?.trim();
      const apiKeySid = env.TWILIO_API_KEY_SID?.trim();
      const apiKeySecret = env.TWILIO_API_KEY_SECRET?.trim();
      const twimlAppSid = env.TWILIO_TWIML_APP_SID?.trim();

      if (!accountSid || !apiKeySid || !apiKeySecret || !twimlAppSid) {
        return Response.json(
          {
            error:
              "Twilio WebRTC Voice SDK credentials are not configured on this deployment."
          },
          { status: 503 }
        );
      }

      const guard = getBudgetGuardStub(env);
      const salt = env.CALLER_HASH_SALT?.trim() || "hold-the-line-default-salt";
      const codeHash = await hashCallerId(suppliedCode, salt);
      const lock = await guard.acquireAccessLock(codeHash, "webrtc");
      if (!lock.acquired) {
        return Response.json({ error: lock.reason }, { status: 429 });
      }

      const sessionCode = (body.sessionCode || generateSessionCode(4)).toUpperCase();
      const token = await mintTwilioVoiceAccessToken({
        accountSid,
        apiKeySid,
        apiKeySecret,
        twimlAppSid,
        identity: `dispatcher-${sessionCode}`
      });

      return Response.json({
        token,
        identity: `dispatcher-${sessionCode}`,
        sessionCode
      });
    }

    if (request.method === "POST" && url.pathname === "/api/twilio/outbound") {
      const body = (await request.json().catch(() => ({}))) as {
        accessCode?: string;
        phoneNumber?: string;
        sessionCode?: string;
        scenarioId?: ScenarioId;
      };
      const expectedCode = env.JUDGE_ACCESS_CODE?.trim() || "DISPATCH-2027";
      const suppliedCode = body.accessCode?.trim() || "";
      if (!timingSafeTextEqual(suppliedCode, expectedCode)) {
        return Response.json(
          { error: "Invalid judge access code." },
          { status: 401 }
        );
      }

      const phone = body.phoneNumber?.trim() || "";
      if (!isAllowedNorthAmericanNumber(phone)) {
        return Response.json(
          {
            error:
              "Outbound callback is restricted to standard +1 US/Canada numbers. International judges can use Browser Softphone or the $0 Simulator."
          },
          { status: 400 }
        );
      }

      const accountSid = env.TWILIO_ACCOUNT_SID?.trim();
      const authToken = env.TWILIO_AUTH_TOKEN?.trim();
      const fromNumber = env.TWILIO_PHONE_NUMBER?.trim();
      if (!accountSid || !authToken || !fromNumber) {
        return Response.json(
          {
            error:
              "Twilio PSTN outbound credentials are not configured on this deployment."
          },
          { status: 503 }
        );
      }

      const guard = getBudgetGuardStub(env);
      const salt = env.CALLER_HASH_SALT?.trim() || "hold-the-line-default-salt";
      const codeHash = await hashCallerId(suppliedCode, salt);
      const lock = await guard.acquireAccessLock(codeHash, "outbound");
      if (!lock.acquired) {
        return Response.json({ error: lock.reason }, { status: 429 });
      }

      const sessionCode = (body.sessionCode || generateSessionCode(4)).toUpperCase();
      const scenario = getScenario(body.scenarioId);
      const { httpOrigin } = resolvePublicOrigin(request);
      const voiceWebhookUrl = `${httpOrigin}/api/twilio/voice?mode=outbound&sessionCode=${encodeURIComponent(
        sessionCode
      )}&scenarioId=${encodeURIComponent(scenario.id)}`;

      const form = new URLSearchParams({
        To: phone,
        From: fromNumber,
        Url: voiceWebhookUrl,
        Timeout: "25"
      });

      const credentials = btoa(`${accountSid}:${authToken}`);
      const res = await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(
          accountSid
        )}/Calls.json`,
        {
          method: "POST",
          headers: {
            Authorization: `Basic ${credentials}`,
            "Content-Type": "application/x-www-form-urlencoded"
          },
          body: form.toString()
        }
      );

      if (!res.ok) {
        await guard.releaseAccessLock(codeHash);
        return Response.json(
          { error: "Twilio rejected outbound call trigger." },
          { status: 502 }
        );
      }

      const created = (await res.json()) as { sid?: string };
      return Response.json({
        callSid: created.sid ?? null,
        sessionCode
      });
    }

    if (url.pathname === "/ws/relay") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return new Response("Expected Upgrade: websocket", { status: 426 });
      }

      const mode = url.searchParams.get("mode") || "sim";
      const authToken = env.TWILIO_AUTH_TOKEN?.trim();
      if (mode !== "sim" && authToken) {
        const sig = request.headers.get("X-Twilio-Signature");
        const { wsOrigin } = resolvePublicOrigin(request);
        const signedUrl = `${wsOrigin}${url.pathname}${url.search}`;
        const valid = await validateTwilioSignature(authToken, sig, signedUrl);
        if (!valid) {
          return new Response("Invalid Twilio WebSocket signature", {
            status: 403
          });
        }
      }

      const sessionCode = (
        url.searchParams.get("sessionCode") || "LOCAL"
      ).toUpperCase();
      const stub = getSessionStub(env, sessionCode);
      return stub.fetch(request);
    }

    if (url.pathname === "/ws/board") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return new Response("Expected Upgrade: websocket", { status: 426 });
      }
      const sessionCode = (
        url.searchParams.get("sessionCode") || "LOCAL"
      ).toUpperCase();
      const stub = getSessionStub(env, sessionCode);
      return stub.fetch(request);
    }

    return env.ASSETS.fetch(request);
  }
};
