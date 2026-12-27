import { describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {}
}));

import {
  JUDGING_RESERVE_USD,
  JUDGING_START_UTC_MS,
  MAX_CONCURRENT_LIVE_CALLS,
  MAX_DAILY_LIVE_SECONDS,
  MIN_SAFE_BALANCE_USD,
  PRE_JUDGING_DAILY_LIVE_SECONDS,
  getDailyLiveSecondsLimit,
  getMinBalanceUsd
} from "../src/worker/budget-logic";
import {
  buildConnectActionTwiml,
  buildConversationRelayTwiml,
  buildInboundMenuTwiml
} from "../src/worker/index";
import { NARRATOR_SAY_VOICE, voiceForScenario } from "../src/worker/scenarios";

describe("Twilio ConversationRelay TwiML, voices, handoff loop, and judging-window budget", () => {
  it("assigns 3 distinct ElevenLabs voices that never match the narrator voice", () => {
    const devon = voiceForScenario("grease-fire-oak");
    const nadia = voiceForScenario("bridge-collision-harbor");
    const arthur = voiceForScenario("lost-child-redwood");

    expect(new Set([devon, nadia, arthur]).size).toBe(3);
    expect(devon).not.toBe(NARRATOR_SAY_VOICE);
    expect(nadia).not.toBe(NARRATOR_SAY_VOICE);
    expect(arthur).not.toBe(NARRATOR_SAY_VOICE);
  });

  it("omits welcomeGreeting and plays ring.mp3 before ConversationRelay connects", () => {
    const xml = buildConversationRelayTwiml({
      httpOrigin: "https://hold-the-line.example",
      wsOrigin: "wss://hold-the-line.example",
      boardId: "board-1234567890abcdef",
      scenarioId: "lost-child-redwood",
      mode: "pstn",
      leaseId: "CA_TEST",
      hints: "Redwood Park"
    });

    expect(xml).not.toContain("welcomeGreeting");
    expect(xml).toContain(
      'url="wss://hold-the-line.example/ws/relay?mode=pstn&amp;boardId=board-1234567890abcdef"'
    );
    expect(xml).not.toContain("&amp;origin=");
    expect(xml).toContain("<Play>https://hold-the-line.example/audio/ring.mp3</Play>");
    expect(xml).toContain('interruptible="speech"');
    expect(xml).toContain('interruptSensitivity="low"');
    expect(xml).toContain('echoPromptFiltering="true"');
    expect(xml).toContain('dtmfDetection="true"');
    expect(xml).toContain(`voice="${voiceForScenario("lost-child-redwood")}"`);
    expect(xml).toContain('<Parameter name="origin" value="https://hold-the-line.example" />');
  });

  it("builds a 911-disclaimer 1-digit inbound menu ending in Hangup (blocks robocalls)", () => {
    const xml = buildInboundMenuTwiml("https://hold-the-line.example");
    expect(xml).toContain("This is not 911");
    expect(xml).toContain('<Gather numDigits="1"');
    expect(xml).toContain("/api/twilio/menu");
    expect(xml).toContain(`voice="${NARRATOR_SAY_VOICE}"`);
    expect(xml).toContain("<Hangup/>");
    expect(xml).not.toContain("<Redirect");
    expect(xml).not.toContain("<ConversationRelay");
  });

  it("reads HandoffData debrief in narrator voice and offers 1 retry / 2 next loop", () => {
    const xml = buildConnectActionTwiml({
      httpOrigin: "https://hold-the-line.example",
      handoffDataRaw: JSON.stringify({
        reason: "UNITS_ON_SCENE",
        scenarioId: "grease-fire-oak",
        boardId: "board-1234567890abcdef",
        mode: "pstn",
        grade: "A",
        score: 80,
        tip: "Confirm a callback number before ending the call."
      })
    });

    expect(xml).toContain(`voice="${NARRATOR_SAY_VOICE}"`);
    expect(xml).toContain("Shift complete. Grade A, 80 out of 100.");
    expect(xml).toContain("Confirm a callback number before ending the call.");
    expect(xml).toContain("/api/twilio/post-call?scenarioId=grease-fire-oak");
    expect(xml).toContain("Press 1 to retry");
    expect(xml).toContain("press 2 for the next scenario");
  });

  it("raises the daily cap from 15 to 45 minutes only during judging", () => {
    const jan28 = Date.UTC(2027, 0, 28, 12, 0, 0);
    const feb06 = Date.UTC(2027, 1, 6, 12, 0, 0);
    const feb20 = Date.UTC(2027, 1, 20, 12, 0, 0);

    expect(getDailyLiveSecondsLimit(jan28)).toBe(PRE_JUDGING_DAILY_LIVE_SECONDS);
    expect(getDailyLiveSecondsLimit(JUDGING_START_UTC_MS)).toBe(
      MAX_DAILY_LIVE_SECONDS
    );
    expect(getDailyLiveSecondsLimit(feb06)).toBe(MAX_DAILY_LIVE_SECONDS);
    expect(getDailyLiveSecondsLimit(feb20)).toBe(PRE_JUDGING_DAILY_LIVE_SECONDS);
  });

  it("holds a judging reserve until judging starts, then releases it", () => {
    expect(getMinBalanceUsd(JUDGING_START_UTC_MS - 1)).toBe(JUDGING_RESERVE_USD);
    expect(getMinBalanceUsd(JUDGING_START_UTC_MS)).toBe(MIN_SAFE_BALANCE_USD);

    // List price: $0.07 ConversationRelay + $0.0085 US local inbound.
    const usdPerMinute = 0.0785;
    const reservedMinutes =
      (JUDGING_RESERVE_USD - MIN_SAFE_BALANCE_USD) / usdPerMinute;
    expect(reservedMinutes).toBeGreaterThanOrEqual(200);

    const inFlightExposureUsd = MAX_CONCURRENT_LIVE_CALLS * 3 * usdPerMinute;
    expect(MIN_SAFE_BALANCE_USD).toBeGreaterThanOrEqual(inFlightExposureUsd);
  });
});
