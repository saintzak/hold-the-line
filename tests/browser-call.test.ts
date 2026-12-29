import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startTwilioWebRtcCall } from "../src/client/net/channels";

type Handler = (...args: unknown[]) => void;

class FakeEmitter {
  private handlers = new Map<string, Handler[]>();
  on(event: string, handler: Handler) {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler]);
  }
  emit(event: string, ...args: unknown[]) {
    for (const handler of this.handlers.get(event) ?? []) handler(...args);
  }
}

class FakeCall extends FakeEmitter {
  open = true;
  disconnect() {
    if (!this.open) return;
    this.open = false;
    this.emit("disconnect");
  }
}

/** Like the real SDK: destroying the device hangs up its call. */
class FakeDevice extends FakeEmitter {
  static last: FakeDevice;
  call = new FakeCall();
  destroyed = false;
  constructor() {
    super();
    FakeDevice.last = this;
  }
  async connect() {
    return this.call;
  }
  destroy() {
    this.destroyed = true;
    this.call.disconnect();
  }
}

vi.mock("@twilio/voice-sdk", () => ({ Device: FakeDevice }));

const TOKEN_EXPIRED = { code: 20104, name: "AccessTokenExpired" };

async function startCall() {
  const onDisconnected = vi.fn();
  const onError = vi.fn();
  await startTwilioWebRtcCall({
    accessCode: "code",
    boardId: "board",
    scenarioId: "grease-fire-oak",
    onDisconnected,
    onError
  });
  return { device: FakeDevice.last, call: FakeDevice.last.call, onDisconnected, onError };
}

describe("browser call", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", async () => Response.json({ token: "signed-token" }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the conversation going when the token expires after the call was answered", async () => {
    const { device, call, onDisconnected, onError } = await startCall();
    call.emit("accept");
    device.emit("error", TOKEN_EXPIRED);

    expect(call.open).toBe(true);
    expect(device.destroyed).toBe(false);
    expect(onDisconnected).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it("releases the device when that call ends later", async () => {
    const { device, call, onDisconnected } = await startCall();
    call.emit("accept");
    device.emit("error", TOKEN_EXPIRED);
    call.disconnect();

    expect(device.destroyed).toBe(true);
    expect(onDisconnected).toHaveBeenCalled();
  });

  it("stops and reports a device error before the call is answered", async () => {
    const { device, call, onError } = await startCall();
    device.emit("error", { code: 20101, name: "AccessTokenInvalid" });

    expect(call.open).toBe(false);
    expect(device.destroyed).toBe(true);
    expect(onError).toHaveBeenCalledTimes(1);
  });
});
