import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  resetProviderCooldowns,
  streamCallerReply
} from "../src/worker/llm-gateway";
import {
  applyDispatcherPrompt,
  createInitialState,
  startSession,
  type CallerTurnPlan
} from "../src/worker/scenario-engine";

function makeSamplePlan(): CallerTurnPlan {
  const base = createInitialState(
    "gw-board",
    "111222",
    "grease-fire-oak",
    "sim",
    1000
  );
  const started = startSession(base, "sim", 1000);
  const prompted = applyDispatcherPrompt(
    started.state,
    "What is your exact street address?",
    3500
  );
  return prompted.plan!;
}

describe("llm-gateway cooldown and stream timeout hardening", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    resetProviderCooldowns();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    resetProviderCooldowns();
  });

  it("cools down Gemini on HTTP 404 and skips redundant retries on subsequent turns", async () => {
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      return new Response("Model not found", { status: 404 });
    }) as typeof fetch;

    const plan = makeSamplePlan();
    const firstTokens: string[] = [];
    const firstProvider = await streamCallerReply({
      plan,
      env: { GEMINI_API_KEY: "test-gemini" },
      signal: new AbortController().signal,
      chunkDelayMs: 0,
      onToken: (tok) => firstTokens.push(tok)
    });

    expect(firstProvider).toBe("scripted-fallback");
    expect(fetchCalls).toBe(1);
    expect(firstTokens.join("")).toContain("418 Oak Street, Apartment 4B");
    expect(firstTokens.join("")).not.toMatch(/[\u2014\u2013]/);

    const secondTokens: string[] = [];
    const secondProvider = await streamCallerReply({
      plan,
      env: { GEMINI_API_KEY: "test-gemini" },
      signal: new AbortController().signal,
      chunkDelayMs: 0,
      onToken: (tok) => secondTokens.push(tok)
    });

    expect(secondProvider).toBe("scripted-fallback");
    expect(fetchCalls).toBe(1);
    expect(secondTokens.join("")).toContain("418 Oak Street, Apartment 4B");
  });

  it("cools down Gemini on HTTP 429 and falls back to scripted dialogue", async () => {
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      return new Response("Rate limited", { status: 429 });
    }) as typeof fetch;

    const plan = makeSamplePlan();
    const tokens1: string[] = [];
    const provider1 = await streamCallerReply({
      plan,
      env: { GEMINI_API_KEY: "test-gemini" },
      signal: new AbortController().signal,
      chunkDelayMs: 0,
      onToken: (tok) => tokens1.push(tok)
    });

    expect(provider1).toBe("scripted-fallback");
    expect(fetchCalls).toBe(1);
    expect(tokens1.join("").length).toBeGreaterThan(10);

    const provider2 = await streamCallerReply({
      plan,
      env: { GEMINI_API_KEY: "test-gemini" },
      signal: new AbortController().signal,
      chunkDelayMs: 0,
      onToken: () => {}
    });

    expect(provider2).toBe("scripted-fallback");
    expect(fetchCalls).toBe(1);
  });

  it("aborts a stalled Gemini SSE stream via totalTimeoutMs after first token without hanging", async () => {
    const encoder = new TextEncoder();
    globalThis.fetch = (async (_input, init) => {
      let sentFirst = false;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          init?.signal?.addEventListener(
            "abort",
            () => {
              try {
                controller.error(new DOMException("Aborted", "AbortError"));
              } catch {
                // Ignore closed stream
              }
            },
            { once: true }
          );
        },
        pull(controller) {
          if (!sentFirst) {
            sentFirst = true;
            controller.enqueue(
              encoder.encode(
                'data: {"candidates":[{"content":{"parts":[{"text":"Stay right here"}]}}]}\n\n'
              )
            );
            return;
          }
          return new Promise<void>(() => {
            // Intentionally stall until totalTimeoutMs aborts the request
          });
        }
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" }
      });
    }) as typeof fetch;

    const plan = makeSamplePlan();
    const events: Array<{ token: string; last: boolean }> = [];
    const provider = await streamCallerReply({
      plan,
      env: { GEMINI_API_KEY: "test-gemini" },
      signal: new AbortController().signal,
      chunkDelayMs: 0,
      ttftTimeoutMs: 25,
      totalTimeoutMs: 60,
      onToken: (token, last) => events.push({ token, last })
    });

    expect(provider).toBe("gemini");
    expect(events.some((e) => e.last)).toBe(true);
    expect(events.map((e) => e.token).join("")).toContain("Stay right here");
  });

  it("aborts a pre-first-token stalled stream and falls back cleanly", async () => {
    globalThis.fetch = (async (_input, init) => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          init?.signal?.addEventListener(
            "abort",
            () => {
              try {
                controller.error(new DOMException("Aborted", "AbortError"));
              } catch {
                // Ignore closed stream
              }
            },
            { once: true }
          );
        },
        pull() {
          return new Promise<void>(() => {
            // Intentionally stall before emitting any token
          });
        }
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" }
      });
    }) as typeof fetch;

    const plan = makeSamplePlan();
    const tokens: string[] = [];
    const provider = await streamCallerReply({
      plan,
      env: { GEMINI_API_KEY: "test-gemini" },
      signal: new AbortController().signal,
      chunkDelayMs: 0,
      ttftTimeoutMs: 40,
      totalTimeoutMs: 80,
      onToken: (tok) => tokens.push(tok)
    });

    expect(provider).toBe("scripted-fallback");
    expect(tokens.join("")).toContain("418 Oak Street, Apartment 4B");
  });
});
