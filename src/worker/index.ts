import type {
  ConfigStatusResponse,
  ScenarioId,
  SessionMode
} from "../shared/protocol";
import { BudgetGuardDO, type AppEnv } from "./budget-guard-do";
import { CallSessionDO } from "./call-session-do";
import { getScenario, SCENARIO_SUMMARIES } from "./scenarios";
import {
  constantTimeStringEqual,
  escapeXml,
  hashCallerId,
  isAllowedNorthAmericanNumber,
  mintTwilioVoiceAccessToken,
  validateTwilioSignature
} from "./twilio-security";

export { BudgetGuardDO, CallSessionDO };

const DEFAULT_ELEVENLABS_VOICE = "ZF6FPAbjXT4488VcRRnw-flash_v2_5-1.18_0.45_0.80";

function generateBoardId(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function generateNumericLinkCode(): string {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  const num = 100000 + ((buf[0] ?? 0) % 900000);
  return String(num);
}

function isValidBoardId(boardId: string | undefined): boardId is string {
  return Boolean(boardId && /^[A-Za-z0-9_-]{16,64}$/.test(boardId));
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
  const forwardedProto = request.headers
    .get("X-Forwarded-Proto")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  const fallbackProto =
    url.protocol.replace(":", "").toLowerCase() === "http" ? "http" : "https";
  const proto =
    forwardedProto === "http" || forwardedProto === "https"
      ? forwardedProto
      : fallbackProto;
  const host = url.host;
  const httpOrigin = `${proto}://${host}`;
  const wsProto = proto === "https" ? "wss" : "ws";
  const wsOrigin = `${wsProto}://${host}`;
  return { httpOrigin, wsOrigin };
}

async function resolveClientIpHash(
  request: Request,
  env: AppEnv
): Promise<string> {
  const rawIp =
    request.headers.get("CF-Connecting-IP")?.trim() ||
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
    "local";
  return hashCallerId(rawIp, resolveHmacKey(env) || "local-rate-limit-key");
}

function getBudgetGuardStub(env: AppEnv): DurableObjectStub<BudgetGuardDO> {
  return env.BUDGET_GUARD_DO.getByName("global-budget-guard");
}

function getSessionStub(env: AppEnv, boardId: string): DurableObjectStub {
  return env.CALL_SESSION_DO.getByName(`board-${boardId}`);
}

function resolveHmacKey(env: AppEnv): string | null {
  const salt = env.CALLER_HASH_SALT?.trim();
  if (salt) return salt;
  const auth = env.TWILIO_AUTH_TOKEN?.trim();
  if (auth) return auth;
  return null;
}

const MIN_JUDGE_ACCESS_CODE_LENGTH = 16;

function resolveJudgeAccessCode(env: AppEnv): string | null {
  const code = env.JUDGE_ACCESS_CODE?.trim() ?? "";
  return code.length >= MIN_JUDGE_ACCESS_CODE_LENGTH ? code : null;
}

function buildConfigStatus(env: AppEnv): ConfigStatusResponse {
  const pstnConfigured = Boolean(
    env.TWILIO_ACCOUNT_SID?.trim() &&
      env.TWILIO_AUTH_TOKEN?.trim() &&
      env.TWILIO_PHONE_NUMBER?.trim()
  );
  const judgeCodeConfigured = Boolean(resolveJudgeAccessCode(env));
  const webrtcConfigured = Boolean(
    pstnConfigured &&
      env.TWILIO_API_KEY_SID?.trim() &&
      env.TWILIO_API_KEY_SECRET?.trim() &&
      env.TWILIO_TWIML_APP_SID?.trim() &&
      judgeCodeConfigured
  );
  const outboundEnabled =
    env.OUTBOUND_ENABLED === "true" && pstnConfigured && judgeCodeConfigured;

  return {
    simulatorReady: true,
    pstnConfigured,
    webrtcConfigured,
    outboundEnabled,
    killSwitchActive: env.KILL_SWITCH === "true",
    phoneNumberDisplay: env.TWILIO_PHONE_NUMBER?.trim() || null,
    scenarios: SCENARIO_SUMMARIES
  };
}

function buildConversationRelayTwiml(params: {
  httpOrigin: string;
  wsOrigin: string;
  boardId: string;
  scenarioId: ScenarioId;
  mode: SessionMode;
  leaseId: string;
  hints: string;
  sayBeforeConnect?: string;
}): string {
  const relayUrl = `${params.wsOrigin}/ws/relay?mode=${encodeURIComponent(
    params.mode
  )}&boardId=${encodeURIComponent(params.boardId)}`;
  const actionUrl = `${
    params.httpOrigin
  }/api/twilio/connect-action?leaseId=${encodeURIComponent(params.leaseId)}`;
  const greeting =
    "Hold the Line dispatch simulation. This call is transcribed. You are the 911 dispatcher: press 1 for fire, 2 for medics, 3 for police. Connecting caller now.";
  const preamble = params.sayBeforeConnect
    ? `\n  <Say>${escapeXml(params.sayBeforeConnect)}</Say>`
    : "";

  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>${preamble}
  <Connect action="${escapeXml(actionUrl)}">
    <ConversationRelay url="${escapeXml(relayUrl)}" welcomeGreeting="${escapeXml(
      greeting
    )}" welcomeGreetingInterruptible="any" interruptible="speech" dtmfDetection="true" ttsProvider="ElevenLabs" voice="${escapeXml(
      DEFAULT_ELEVENLABS_VOICE
    )}" elevenlabsTextNormalization="on" hints="${escapeXml(params.hints)}">
      <Parameter name="boardId" value="${escapeXml(params.boardId)}" />
      <Parameter name="scenarioId" value="${escapeXml(params.scenarioId)}" />
      <Parameter name="mode" value="${escapeXml(params.mode)}" />
      <Parameter name="leaseId" value="${escapeXml(params.leaseId)}" />
    </ConversationRelay>
  </Connect>
</Response>`;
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
      const guard = getBudgetGuardStub(env);
      const ipHash = await resolveClientIpHash(request, env);
      const sessionLimit = await guard.checkRateLimit(
        `session-create:${ipHash}`,
        30,
        10 * 60 * 1000
      );
      if (!sessionLimit.allowed) {
        return Response.json(
          { error: "Session creation rate limit exceeded; please retry shortly." },
          { status: 429 }
        );
      }

      const body = (await request.json().catch(() => ({}))) as {
        scenarioId?: ScenarioId;
        mode?: SessionMode;
      };
      const boardId = generateBoardId();
      const scenarioId = getScenario(body.scenarioId).id;
      const mode: SessionMode = body.mode ?? "sim";

      let linkCode = generateNumericLinkCode();
      let linkRegistered = false;
      for (let attempt = 0; attempt < 5; attempt++) {
        const registered = await guard.registerBoardLink(
          linkCode,
          boardId,
          scenarioId
        );
        if (registered) {
          linkRegistered = true;
          break;
        }
        linkCode = generateNumericLinkCode();
      }
      if (!linkRegistered) {
        return Response.json(
          { error: "Unable to allocate unique board link code; please retry." },
          { status: 503 }
        );
      }

      const stub = getSessionStub(env, boardId);
      const initUrl = new URL(request.url);
      initUrl.pathname = "/init";
      initUrl.searchParams.set("boardId", boardId);
      initUrl.searchParams.set("linkCode", linkCode);
      return stub.fetch(
        new Request(initUrl.toString(), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ scenarioId, mode, linkCode })
        })
      );
    }

    const sessionMatch = /^\/api\/session\/([A-Za-z0-9_-]{1,64})$/.exec(
      url.pathname
    );
    if (request.method === "GET" && sessionMatch?.[1]) {
      const candidate = sessionMatch[1];
      if (!isValidBoardId(candidate)) {
        return Response.json({ error: "Session not found." }, { status: 404 });
      }
      const stub = getSessionStub(env, candidate);
      const target = new URL(request.url);
      target.searchParams.set("boardId", candidate);
      return stub.fetch(new Request(target.toString(), { method: "GET" }));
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
      const hmacKey = resolveHmacKey(env) || "local-dev-hash-key";
      const fromNumber = formParams.From || "anonymous";
      const isOutboundApi = formParams.Direction === "outbound-api";
      const channel: "pstn" | "webrtc" | "outbound" = isOutboundApi
        ? "outbound"
        : fromNumber.startsWith("client:")
          ? "webrtc"
          : "pstn";

      const callerHash =
        channel === "outbound"
          ? undefined
          : await hashCallerId(fromNumber, hmacKey);

      const outboundLeaseId = isOutboundApi
        ? url.searchParams.get("outboundLeaseId")?.trim()
        : undefined;
      const reusedOutboundLease =
        outboundLeaseId && (await guard.hasActiveLease(outboundLeaseId))
          ? outboundLeaseId
          : null;

      const leaseId =
        reusedOutboundLease ||
        formParams.CallSid ||
        `lease-${generateBoardId().slice(0, 12)}`;

      if (!reusedOutboundLease) {
        const permit = await guard.checkAndAcquireLiveCall({
          leaseId,
          channel,
          callerHash
        });

        if (!permit.allowed) {
          return buildDegradedTwiml(
            permit.reason ||
              "Simulation line unavailable. Please watch the public demo video or practice in your browser."
          );
        }
      }

      const explicitBoard = url.searchParams.get("boardId") || formParams.boardId;
      const explicitScenario =
        url.searchParams.get("scenarioId") || formParams.scenarioId;
      const { httpOrigin, wsOrigin } = resolvePublicOrigin(request);

      if (isValidBoardId(explicitBoard)) {
        const sessionStub = getSessionStub(env, explicitBoard);
        const initUrl = new URL(request.url);
        initUrl.pathname = "/init";
        initUrl.searchParams.set("boardId", explicitBoard);
        const initRes = await sessionStub.fetch(
          new Request(initUrl.toString(), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              scenarioId: explicitScenario
                ? getScenario(explicitScenario).id
                : undefined,
              mode: channel
            })
          })
        );
        if (!initRes.ok) {
          await guard.releaseLiveCall(leaseId, 0);
          return buildDegradedTwiml(
            "An active call is already connected on this dispatch board."
          );
        }
        const initData = (await initRes.json()) as {
          snapshot: { scenarioId: ScenarioId };
        };
        const scenario = getScenario(initData.snapshot.scenarioId);
        return xmlResponse(
          buildConversationRelayTwiml({
            httpOrigin,
            wsOrigin,
            boardId: explicitBoard,
            scenarioId: scenario.id,
            mode: channel,
            leaseId,
            hints: scenario.sttHints
          })
        );
      }

      const linkAction = `${httpOrigin}/api/twilio/link-board?leaseId=${encodeURIComponent(
        leaseId
      )}`;
      const skipAction = `${httpOrigin}/api/twilio/link-board?skip=1&leaseId=${encodeURIComponent(
        leaseId
      )}`;
      const gatherTwiml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Gather numDigits="6" timeout="6" finishOnKey="#" action="${escapeXml(
    linkAction
  )}" method="POST">
    <Say>Hold the Line dispatch simulation. Enter your six digit board code, or press pound to start a solo shift.</Say>
  </Gather>
  <Redirect method="POST">${escapeXml(skipAction)}</Redirect>
</Response>`;
      return xmlResponse(gatherTwiml);
    }

    if (request.method === "POST" && url.pathname === "/api/twilio/link-board") {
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
      const leaseId =
        url.searchParams.get("leaseId") ||
        formParams.CallSid ||
        `lease-${generateBoardId().slice(0, 12)}`;
      const digits = (formParams.Digits || "").trim();
      const skipped =
        url.searchParams.get("skip") === "1" || digits === "" || digits === "#";

      let boardId: string | null = null;
      let matchedLink = false;
      if (!skipped && /^\d{6}$/.test(digits)) {
        const resolved = await guard.resolveBoardLink(digits);
        if (resolved) {
          boardId = resolved.boardId;
          matchedLink = true;
        }
      }

      const sayBeforeConnect =
        !skipped && !matchedLink
          ? "Board code not found. Starting a solo shift."
          : undefined;

      if (!boardId) {
        boardId = generateBoardId();
      }

      const sessionStub = getSessionStub(env, boardId);
      const initUrl = new URL(request.url);
      initUrl.pathname = "/init";
      initUrl.searchParams.set("boardId", boardId);
      const initRes = await sessionStub.fetch(
        new Request(initUrl.toString(), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            scenarioId: matchedLink ? undefined : "grease-fire-oak",
            mode: "pstn"
          })
        })
      );
      if (!initRes.ok) {
        await guard.releaseLiveCall(leaseId, 0);
        return buildDegradedTwiml(
          "Selected dispatch board already has an active call. Goodbye."
        );
      }

      const initData = (await initRes.json()) as {
        snapshot: { scenarioId: ScenarioId };
      };
      const { httpOrigin, wsOrigin } = resolvePublicOrigin(request);
      const scenario = getScenario(initData.snapshot.scenarioId);
      return xmlResponse(
        buildConversationRelayTwiml({
          httpOrigin,
          wsOrigin,
          boardId,
          scenarioId: scenario.id,
          mode: "pstn",
          leaseId,
          hints: scenario.sttHints,
          sayBeforeConnect
        })
      );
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

      const leaseId = url.searchParams.get("leaseId") || formParams.CallSid;
      if (leaseId) {
        const duration = Number.parseInt(formParams.CallDuration || "0", 10);
        const guard = getBudgetGuardStub(env);
        await guard.releaseLiveCall(
          leaseId,
          Number.isFinite(duration) ? duration : 0
        );
      }

      return xmlResponse(
        `<?xml version="1.0" encoding="UTF-8"?><Response><Say>Simulation line closed. Thank you for testing Hold the Line. Goodbye.</Say><Hangup/></Response>`
      );
    }

    if (request.method === "POST" && url.pathname === "/api/twilio/token") {
      const expectedCode = resolveJudgeAccessCode(env);
      if (!expectedCode) {
        return Response.json(
          { error: "Judge access code is not configured on this deployment." },
          { status: 503 }
        );
      }

      const guard = getBudgetGuardStub(env);
      const ipHash = await resolveClientIpHash(request, env);
      const authBucket = `auth-attempt:${ipHash}`;
      const authPermit = await guard.consumeAuthAttempt(authBucket);
      if (!authPermit.allowed) {
        return Response.json(
          { error: "Too many access code attempts; please retry later." },
          { status: 429 }
        );
      }

      const body = (await request.json().catch(() => ({}))) as {
        accessCode?: string;
        boardId?: string;
      };
      const suppliedCode = body.accessCode?.trim() || "";
      if (!constantTimeStringEqual(suppliedCode, expectedCode)) {
        return Response.json(
          { error: "Invalid judge access code." },
          { status: 401 }
        );
      }
      await guard.refundAuthAttempt(authBucket);

      const accountSid = env.TWILIO_ACCOUNT_SID?.trim();
      const apiKeySid = env.TWILIO_API_KEY_SID?.trim();
      const apiKeySecret = env.TWILIO_API_KEY_SECRET?.trim();
      const twimlAppSid = env.TWILIO_TWIML_APP_SID?.trim();

      if (!accountSid || !apiKeySid || !apiKeySecret || !twimlAppSid) {
        return Response.json(
          {
            error:
              "Twilio browser calling credentials are not configured on this deployment."
          },
          { status: 503 }
        );
      }

      const permit = await guard.canMintWebRtcToken();
      if (!permit.allowed) {
        return Response.json({ error: permit.reason }, { status: 429 });
      }

      const boardId = isValidBoardId(body.boardId)
        ? body.boardId
        : generateBoardId();
      const token = await mintTwilioVoiceAccessToken({
        accountSid,
        apiKeySid,
        apiKeySecret,
        twimlAppSid,
        identity: `dispatcher-${boardId.slice(0, 12)}`,
        ttlSeconds: 120
      });

      return Response.json({
        token,
        identity: `dispatcher-${boardId.slice(0, 12)}`,
        boardId
      });
    }

    if (request.method === "POST" && url.pathname === "/api/twilio/outbound") {
      if (env.OUTBOUND_ENABLED !== "true") {
        return Response.json(
          {
            error:
              "Outbound phone callbacks are disabled on this deployment. Dial the phone number directly or call from your browser."
          },
          { status: 503 }
        );
      }

      const expectedCode = resolveJudgeAccessCode(env);
      if (!expectedCode) {
        return Response.json(
          { error: "Judge access code is not configured on this deployment." },
          { status: 503 }
        );
      }

      const guard = getBudgetGuardStub(env);
      const ipHash = await resolveClientIpHash(request, env);
      const outboundAuthBucket = `auth-attempt:${ipHash}`;
      const authPermit = await guard.consumeAuthAttempt(outboundAuthBucket);
      if (!authPermit.allowed) {
        return Response.json(
          { error: "Too many access code attempts; please retry later." },
          { status: 429 }
        );
      }

      const body = (await request.json().catch(() => ({}))) as {
        accessCode?: string;
        phoneNumber?: string;
        boardId?: string;
        scenarioId?: ScenarioId;
      };
      const suppliedCode = body.accessCode?.trim() || "";
      if (!constantTimeStringEqual(suppliedCode, expectedCode)) {
        return Response.json(
          { error: "Invalid judge access code." },
          { status: 401 }
        );
      }
      await guard.refundAuthAttempt(outboundAuthBucket);

      const phone = body.phoneNumber?.trim() || "";
      if (!isAllowedNorthAmericanNumber(phone)) {
        return Response.json(
          {
            error:
              "Outbound callback is restricted to standard +1 US/Canada numbers. International judges can call from browser."
          },
          { status: 400 }
        );
      }

      const accountSid = env.TWILIO_ACCOUNT_SID?.trim();
      const authToken = env.TWILIO_AUTH_TOKEN?.trim();
      const fromNumber = env.TWILIO_PHONE_NUMBER?.trim();
      const hmacKey = resolveHmacKey(env);
      if (!accountSid || !authToken || !fromNumber || !hmacKey) {
        return Response.json(
          {
            error:
              "Twilio outbound credentials are not configured on this deployment."
          },
          { status: 503 }
        );
      }

      const boardId = isValidBoardId(body.boardId)
        ? body.boardId
        : generateBoardId();
      const leaseId = `outbound-${boardId.slice(0, 12)}-${Date.now()}`;
      const destHash = await hashCallerId(phone, hmacKey);
      const permit = await guard.checkAndAcquireLiveCall({
        leaseId,
        channel: "outbound",
        destHash
      });
      if (!permit.allowed) {
        return Response.json({ error: permit.reason }, { status: 429 });
      }

      const scenario = getScenario(body.scenarioId);
      const { httpOrigin } = resolvePublicOrigin(request);
      const voiceWebhookUrl = `${httpOrigin}/api/twilio/voice?mode=outbound&boardId=${encodeURIComponent(
        boardId
      )}&scenarioId=${encodeURIComponent(
        scenario.id
      )}&outboundLeaseId=${encodeURIComponent(leaseId)}`;

      const form = new URLSearchParams({
        To: phone,
        From: fromNumber,
        Url: voiceWebhookUrl,
        Timeout: "25",
        TimeLimit: "330"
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
        await guard.releaseLiveCall(leaseId, 0);
        return Response.json(
          { error: "Twilio rejected outbound call trigger." },
          { status: 502 }
        );
      }

      const created = (await res.json()) as { sid?: string };
      return Response.json({
        callSid: created.sid ?? null,
        boardId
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

      const boardId = url.searchParams.get("boardId") || undefined;
      if (!isValidBoardId(boardId)) {
        return new Response("Invalid or missing boardId", { status: 404 });
      }
      const stub = getSessionStub(env, boardId);
      return stub.fetch(request);
    }

    if (url.pathname === "/ws/board") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return new Response("Expected Upgrade: websocket", { status: 426 });
      }
      const boardId = url.searchParams.get("boardId") || undefined;
      if (!isValidBoardId(boardId)) {
        return new Response("Invalid or missing boardId", { status: 404 });
      }
      const stub = getSessionStub(env, boardId);
      return stub.fetch(request);
    }

    return env.ASSETS.fetch(request);
  }
};
