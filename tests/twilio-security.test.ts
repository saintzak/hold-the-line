import { describe, expect, it } from "vitest";
import {
  computeTwilioSignature,
  hashCallerId,
  isAllowedNorthAmericanNumber,
  mintTwilioVoiceAccessToken,
  validateTwilioSignature
} from "../src/worker/twilio-security";
import { MAX_CALL_DURATION_MS } from "../src/worker/scenario-engine";

describe("Twilio signature & security guards", () => {
  const authToken = "test_auth_token_1234567890abcdef";

  it("validates HTTPS POST webhook signature with sorted form parameters", async () => {
    const url = "https://hold-the-line.example.workers.dev/api/twilio/voice";
    const params = {
      To: "+14155550100",
      From: "+14155550199",
      CallSid: "CA00000000000000000000000000000001"
    };
    const sig = await computeTwilioSignature(authToken, url, params);
    expect(await validateTwilioSignature(authToken, sig, url, params)).toBe(
      true
    );
    expect(
      await validateTwilioSignature(authToken, "invalid-sig", url, params)
    ).toBe(false);
  });

  it("validates WSS WebSocket handshake signature and rejects trailing slash mismatch", async () => {
    const wsUrl =
      "wss://hold-the-line.example.workers.dev/ws/relay?mode=pstn&boardId=board_1234567890123456";
    const sig = await computeTwilioSignature(authToken, wsUrl);

    expect(await validateTwilioSignature(authToken, sig, wsUrl)).toBe(true);
    expect(
      await validateTwilioSignature(
        authToken,
        sig,
        "wss://hold-the-line.example.workers.dev/ws/relay/?mode=pstn&boardId=board_1234567890123456"
      )
    ).toBe(false);
    expect(await validateTwilioSignature(authToken, null, wsUrl)).toBe(false);
  });

  it("hashes caller IDs via HMAC-SHA256 deterministically without exposing raw digits", async () => {
    const h1 = await hashCallerId("+14155550199", "secret-key-a");
    const h2 = await hashCallerId("+14155550199", "secret-key-a");
    const h3 = await hashCallerId("+14155550199", "secret-key-b");

    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
    expect(h1).not.toContain("4155550199");
    expect(h1.length).toBe(64);
  });

  it("allows standard +1 US/Canada numbers and blocks international or IRSF premium area codes", () => {
    expect(isAllowedNorthAmericanNumber("+14155550199")).toBe(true);
    expect(isAllowedNorthAmericanNumber("+12125550144")).toBe(true);
    expect(isAllowedNorthAmericanNumber("+14165550188")).toBe(true);

    expect(isAllowedNorthAmericanNumber("+84901234567")).toBe(false);
    expect(isAllowedNorthAmericanNumber("+447911123456")).toBe(false);
    expect(isAllowedNorthAmericanNumber("+19005550100")).toBe(false);
    expect(isAllowedNorthAmericanNumber("+19765550100")).toBe(false);
    expect(isAllowedNorthAmericanNumber("+18095550100")).toBe(false);
    expect(isAllowedNorthAmericanNumber("+18765550100")).toBe(false);
    expect(isAllowedNorthAmericanNumber("4155550199")).toBe(false);
  });

  it("mints HS256 JWT voice access tokens that outlast the longest call", async () => {
    const token = await mintTwilioVoiceAccessToken({
      accountSid: "AC_SAMPLE_TEST_ONLY",
      apiKeySid: "SK_SAMPLE_TEST_ONLY",
      apiKeySecret: "secret_key_value",
      twimlAppSid: "AP_SAMPLE_TEST_ONLY",
      identity: "dispatcher-board1234",
      nowSeconds: 1_700_000_000
    });

    const parts = token.split(".");
    expect(parts.length).toBe(3);
    const payload = JSON.parse(
      Buffer.from(parts[1] ?? "", "base64url").toString("utf8")
    ) as {
      sub: string;
      iat: number;
      exp: number;
      grants: { identity: string; voice: { outgoing: { application_sid: string } } };
    };
    expect(payload.sub).toBe("AC_SAMPLE_TEST_ONLY");
    // The notice, the longest conversation and the graded debrief all fit in one token.
    expect((payload.exp - payload.iat) * 1000).toBeGreaterThanOrEqual(
      MAX_CALL_DURATION_MS + 120_000
    );
    expect(payload.grants.identity).toBe("dispatcher-board1234");
    expect(payload.grants.voice.outgoing.application_sid).toBe(
      "AP_SAMPLE_TEST_ONLY"
    );
  });
});
