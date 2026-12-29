import type { ScenarioId } from "../../shared/protocol";
import { playDtmfTone } from "../lib/audio";

export interface VoiceCallLike {
  sendDigits?: (digits: string) => void;
  disconnect?: () => void;
  on?: (event: string, cb: () => void) => void;
}

export interface VoiceDeviceLike {
  connect: (options?: {
    params?: Record<string, string>;
  }) => Promise<VoiceCallLike>;
  destroy: () => void;
  on?: (event: string, cb: () => void) => void;
}

export async function startTwilioWebRtcCall(args: {
  accessCode: string;
  boardId: string;
  scenarioId: ScenarioId;
  onDisconnected: () => void;
  onError: (message: string) => void;
}): Promise<{ device: VoiceDeviceLike; call: VoiceCallLike }> {
  const res = await fetch("/api/twilio/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      accessCode: args.accessCode,
      boardId: args.boardId
    })
  });
  const data = (await res.json()) as { token?: string; error?: string };
  if (!res.ok || !data.token) {
    throw new Error(data.error || "Unable to mint WebRTC Voice token.");
  }

  const sdk = await import("@twilio/voice-sdk");
  const device = new sdk.Device(data.token, {
    logLevel: 1
  }) as unknown as VoiceDeviceLike;

  const cleanup = () => {
    try {
      device.destroy();
    } catch {
      // Ignore double destroy
    }
    args.onDisconnected();
  };

  // An answered call keeps its own audio connection and reports its own end.
  // Destroying the device would hang up on someone who is still talking.
  let answered = false;
  device.on?.("error", () => {
    if (answered) return;
    cleanup();
    args.onError("WebRTC voice device disconnected.");
  });

  const call = await device.connect({
    params: {
      boardId: args.boardId,
      scenarioId: args.scenarioId,
      mode: "webrtc"
    }
  });

  call.on?.("accept", () => {
    answered = true;
  });
  call.on?.("disconnect", cleanup);
  call.on?.("error", () => {
    cleanup();
    args.onError("WebRTC call encountered an audio error.");
  });

  return { device, call };
}

export function sendWebRtcDigit(call: VoiceCallLike | null, digit: string): void {
  if (!call?.sendDigits) return;
  playDtmfTone(digit);
  call.sendDigits(digit);
}

export async function triggerTwilioOutbound(args: {
  accessCode: string;
  phoneNumber: string;
  boardId: string;
  scenarioId: ScenarioId;
}): Promise<{ callSid?: string }> {
  const res = await fetch("/api/twilio/outbound", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(args)
  });
  const data = (await res.json()) as { callSid?: string; error?: string };
  if (!res.ok) {
    throw new Error(data.error || "Outbound trigger rejected.");
  }
  return { callSid: data.callSid };
}
