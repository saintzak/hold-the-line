import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createEchoFilter,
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

  it("cools down both Gemini models on HTTP 404 and skips redundant retries on subsequent turns", async () => {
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
    expect(fetchCalls).toBe(2);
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
    expect(fetchCalls).toBe(2);
    expect(secondTokens.join("")).toContain("418 Oak Street, Apartment 4B");
  });

  it("cools down both Gemini models on HTTP 429 and falls back to scripted dialogue", async () => {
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
    expect(fetchCalls).toBe(2);
    expect(tokens1.join("").length).toBeGreaterThan(10);

    const provider2 = await streamCallerReply({
      plan,
      env: { GEMINI_API_KEY: "test-gemini" },
      signal: new AbortController().signal,
      chunkDelayMs: 0,
      onToken: () => {}
    });

    expect(provider2).toBe("scripted-fallback");
    expect(fetchCalls).toBe(2);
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

  function geminiReplyAfter(
    delayMs: number,
    text: string,
    signal?: AbortSignal | null
  ): Promise<Response> {
    return new Promise((resolve, reject) => {
      const frame = JSON.stringify({
        candidates: [{ content: { parts: [{ text }] } }]
      });
      const timer = setTimeout(
        () => resolve(new Response(`data: ${frame}\n\n`, { status: 200 })),
        delayMs
      );
      signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      });
    });
  }

  async function askGemini(hedgeDelayMs: number) {
    const tokens: string[] = [];
    const provider = await streamCallerReply({
      plan: { ...makeSamplePlan(), requiredPhrases: [] },
      env: { GEMINI_API_KEY: "test-gemini" },
      signal: new AbortController().signal,
      ttftTimeoutMs: 1_500,
      hedgeDelayMs,
      onToken: (tok) => tokens.push(tok)
    });
    return { provider, text: tokens.join("").trim() };
  }

  it("races a second Gemini request when the first is slow and speaks only the winner", async () => {
    let fetchCalls = 0;
    const aborted: number[] = [];
    globalThis.fetch = ((_input: unknown, init?: RequestInit) => {
      const call = ++fetchCalls;
      init?.signal?.addEventListener("abort", () => aborted.push(call));
      return call === 1
        ? geminiReplyAfter(1_200, "Slow answer.", init?.signal)
        : geminiReplyAfter(5, "Fast answer.", init?.signal);
    }) as typeof fetch;

    expect(await askGemini(30)).toEqual({ provider: "gemini", text: "Fast answer." });
    expect(fetchCalls).toBe(2);
    expect(aborted).toContain(1);
  });

  it("sends a single Gemini request when the first answers quickly", async () => {
    let fetchCalls = 0;
    globalThis.fetch = ((_input: unknown, init?: RequestInit) => {
      fetchCalls += 1;
      return geminiReplyAfter(5, "Quick.", init?.signal);
    }) as typeof fetch;

    expect(await askGemini(400)).toEqual({ provider: "gemini", text: "Quick." });
    expect(fetchCalls).toBe(1);
  });

  it("keeps the first answer when the second request is rate limited, then stops hedging", async () => {
    let fetchCalls = 0;
    globalThis.fetch = ((_input: unknown, init?: RequestInit) => {
      fetchCalls += 1;
      return fetchCalls === 2
        ? Promise.resolve(new Response("Rate limited", { status: 429 }))
        : geminiReplyAfter(150, "Primary.", init?.signal);
    }) as typeof fetch;

    expect(await askGemini(30)).toEqual({ provider: "gemini", text: "Primary." });
    expect(fetchCalls).toBe(2);
    expect(await askGemini(30)).toEqual({ provider: "gemini", text: "Primary." });
    expect(fetchCalls).toBe(3);
  });

  const PRIMARY = "gemini-3.5-flash-lite";
  const BACKUP = "gemini-3.1-flash-lite";

  function recordModels(
    reply: (model: string, signal?: AbortSignal | null) => Promise<Response>
  ) {
    const asked: string[] = [];
    globalThis.fetch = ((input: unknown, init?: RequestInit) => {
      const model = /models\/([^:]+):/.exec(String(input))?.[1] ?? "";
      asked.push(model);
      return reply(model, init?.signal);
    }) as typeof fetch;
    return asked;
  }

  it("asks only the primary model when it answers in time", async () => {
    const asked = recordModels((_model, signal) => geminiReplyAfter(5, "Quick.", signal));
    expect((await askGemini(400)).text).toBe("Quick.");
    expect(asked).toEqual([PRIMARY]);
  });

  it("asks the backup model, not the primary again, when the primary is slow", async () => {
    const asked = recordModels((model, signal) =>
      model === PRIMARY
        ? geminiReplyAfter(1_200, "Slow.", signal)
        : geminiReplyAfter(5, "Backup.", signal)
    );
    expect((await askGemini(30)).text).toBe("Backup.");
    expect(asked).toEqual([PRIMARY, BACKUP]);
  });

  it.each([
    [429, "rests the primary", [BACKUP]],
    [503, "asks the primary again next turn", [PRIMARY, BACKUP]]
  ])("answers from the backup at once on HTTP %i and %s", async (status, _then, nextTurn) => {
    const asked = recordModels((model, signal) =>
      model === PRIMARY
        ? Promise.resolve(new Response("Refused", { status }))
        : geminiReplyAfter(5, "Backup.", signal)
    );
    const startedAt = Date.now();
    expect((await askGemini(1_200)).text).toBe("Backup.");
    expect(Date.now() - startedAt).toBeLessThan(600);
    expect(asked).toEqual([PRIMARY, BACKUP]);
    asked.length = 0;
    expect((await askGemini(1_200)).text).toBe("Backup.");
    expect(asked).toEqual(nextTurn);
  });

  it("speaks the requested fact without waiting for the model", async () => {
    const tokens: string[] = [];
    let spokenBeforeModelAnswered = "";
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      const response = await geminiReplyAfter(20, "Please hurry!", init?.signal);
      spokenBeforeModelAnswered = tokens.join("");
      return response;
    }) as typeof fetch;

    await streamCallerReply({
      plan: makeSamplePlan(),
      env: { GEMINI_API_KEY: "test-gemini" },
      signal: new AbortController().signal,
      onToken: (tok) => tokens.push(tok)
    });
    expect(spokenBeforeModelAnswered).toContain("418 Oak Street, Apartment 4B");
    expect(tokens.join("")).toContain("Please hurry!");
    expect(tokens.join("").match(/418 Oak Street/g)).toHaveLength(1);
  });

  it.each([
    ["418 Oak Street, Apartment 4B! Hurry, it is spreading!", "Hurry, it is spreading!"],
    ["It is four eighteen Oak Street, apartment four B. Please hurry!", "Please hurry!"],
    ["Oh god, it is 555-0148. Five five five, zero one four eight! Hurry!", "Hurry!"],
    ["The smoke is getting thick! Hurry!", "The smoke is getting thick! Hurry!"],
    ["I am at 418 Oak Street, Apartment 4B", ""]
  ])("drops opening sentences that repeat spoken facts: %s", (reply, expected) => {
    let spoken = "";
    let ended = 0;
    const speak = createEchoFilter(
      ["418 Oak Street, Apartment 4B", "555-0148"],
      (token, last) => {
        spoken += token;
        if (last) ended += 1;
      }
    );
    for (const chunk of reply.match(/.{1,7}/g) ?? []) speak(chunk, false);
    speak("", true);
    expect(spoken).toBe(expected);
    expect(ended).toBe(1);
  });

  it("does not repeat the fact when a slow model falls back to scripted dialogue", async () => {
    globalThis.fetch = ((_input: unknown, init?: RequestInit) =>
      geminiReplyAfter(5_000, "Too late.", init?.signal)) as typeof fetch;
    const tokens: string[] = [];
    const provider = await streamCallerReply({
      plan: makeSamplePlan(),
      env: { GEMINI_API_KEY: "test-gemini" },
      signal: new AbortController().signal,
      chunkDelayMs: 0,
      ttftTimeoutMs: 40,
      onToken: (tok) => tokens.push(tok)
    });
    expect(provider).toBe("scripted-fallback");
    expect(tokens.join("").match(/418 Oak Street/g)).toHaveLength(1);
    expect(tokens.join("").length).toBeGreaterThan(40);
  });
});
