import type { CallerTurnPlan } from "./scenario-engine";

export interface LlmGatewayEnv {
  GROQ_API_KEY?: string;
  GEMINI_API_KEY?: string;
}

export const STREAM_TOTAL_TIMEOUT_MS = 8_000;
const GROQ_TTFT_TIMEOUT_MS = 1_200;
const GEMINI_TTFT_TIMEOUT_MS = 2_000;
const PROVIDER_COOLDOWN_MS = 60_000;
const providerCooldowns = {
  groqUntil: 0,
  geminiUntil: 0
};

function shouldCooldownStatus(status: number): boolean {
  return (
    status === 401 ||
    status === 403 ||
    status === 404 ||
    status === 429 ||
    status >= 500
  );
}

export function resetProviderCooldowns(): void {
  providerCooldowns.groqUntil = 0;
  providerCooldowns.geminiUntil = 0;
}

export function normalizeForSpeech(text: string): string {
  return text
    .replace(/^\s*(?:caller|assistant|dispatcher)\s*:\s*/i, "")
    .replace(/\[[^\]\n]{1,40}\]/g, " ")
    .replace(/(?<!\*)\*[^*\n]{1,28}\*(?!\*)/g, " ")
    .replace(/[*`_~]+/g, "")
    .replace(/[\u2014\u2013]/g, ", ")
    .replace(/\b(\d{3})-(\d{4})\b/g, "$1, $2")
    .replace(/\s+([,.!?;:])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function splitWordChunks(text: string): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const chunks: string[] = [];
  for (let i = 0; i < words.length; i += 2) {
    const slice = words.slice(i, i + 2).join(" ");
    chunks.push(i + 2 < words.length ? `${slice} ` : slice);
  }
  return chunks.length > 0 ? chunks : [text];
}

function sanitizeStreamChunk(chunk: string): string {
  return chunk.replace(/[\u2014\u2013]/g, ", ");
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(new DOMException("Aborted", "AbortError"));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function formatRequiredFactsPrefix(requiredPhrases: string[]): string {
  if (requiredPhrases.length === 0) return "";
  return `${requiredPhrases.map((p) => normalizeForSpeech(p)).join(", ")}. `;
}

async function tryGroqStream(
  apiKey: string,
  plan: CallerTurnPlan,
  signal: AbortSignal,
  ttftTimeoutMs: number,
  totalTimeoutMs: number,
  emitPrefixOnce: () => void,
  onToken: (token: string, last: boolean) => void
): Promise<boolean> {
  if (Date.now() < providerCooldowns.groqUntil) {
    return false;
  }

  const streamController = new AbortController();
  const combinedSignal = AbortSignal.any([signal, streamController.signal]);
  let receivedFirstToken = false;
  const ttftTimer = setTimeout(() => {
    if (!receivedFirstToken) {
      streamController.abort();
    }
  }, ttftTimeoutMs);
  const totalTimer = setTimeout(() => {
    streamController.abort();
  }, totalTimeoutMs);
  const clearTimers = () => {
    clearTimeout(ttftTimer);
    clearTimeout(totalTimer);
  };

  try {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: "llama-3.3-70b-versatile",
        stream: true,
        max_tokens: 72,
        temperature: 0.55,
        messages: [
          { role: "system", content: plan.systemPrompt },
          { role: "user", content: plan.userPrompt }
        ]
      }),
      signal: combinedSignal
    });

    if (!res.ok || !res.body) {
      clearTimers();
      if (shouldCooldownStatus(res.status)) {
        providerCooldowns.groqUntil = Date.now() + PROVIDER_COOLDOWN_MS;
      }
      return false;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (payload === "[DONE]") {
          clearTimers();
          if (receivedFirstToken) {
            onToken("", true);
          }
          return receivedFirstToken;
        }
        try {
          const parsed = JSON.parse(payload) as {
            choices?: Array<{ delta?: { content?: string } }>;
          };
          const chunk = parsed.choices?.[0]?.delta?.content;
          if (chunk) {
            if (!receivedFirstToken) {
              receivedFirstToken = true;
              clearTimeout(ttftTimer);
              emitPrefixOnce();
            }
            onToken(sanitizeStreamChunk(chunk), false);
          }
        } catch {
          // Ignore malformed SSE keepalive frames
        }
      }
    }

    clearTimers();
    if (receivedFirstToken) {
      onToken("", true);
      return true;
    }
    return false;
  } catch {
    clearTimers();
    if (receivedFirstToken && !signal.aborted) {
      onToken("", true);
      return true;
    }
    return signal.aborted;
  }
}

async function tryGeminiStream(
  apiKey: string,
  plan: CallerTurnPlan,
  signal: AbortSignal,
  ttftTimeoutMs: number,
  totalTimeoutMs: number,
  emitPrefixOnce: () => void,
  onToken: (token: string, last: boolean) => void
): Promise<boolean> {
  if (Date.now() < providerCooldowns.geminiUntil) {
    return false;
  }

  const streamController = new AbortController();
  const combinedSignal = AbortSignal.any([signal, streamController.signal]);
  let receivedFirstToken = false;
  const ttftTimer = setTimeout(() => {
    if (!receivedFirstToken) {
      streamController.abort();
    }
  }, ttftTimeoutMs);
  const totalTimer = setTimeout(() => {
    streamController.abort();
  }, totalTimeoutMs);
  const clearTimers = () => {
    clearTimeout(ttftTimer);
    clearTimeout(totalTimer);
  };

  try {
    const endpoint =
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:streamGenerateContent?alt=sse";
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: plan.systemPrompt }] },
        contents: [{ role: "user", parts: [{ text: plan.userPrompt }] }],
        generationConfig: {
          maxOutputTokens: 80,
          temperature: 0.55,
          thinkingConfig: { thinkingLevel: "minimal" }
        }
      }),
      signal: combinedSignal
    });

    if (!res.ok || !res.body) {
      clearTimers();
      if (shouldCooldownStatus(res.status)) {
        providerCooldowns.geminiUntil = Date.now() + PROVIDER_COOLDOWN_MS;
      }
      return false;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload) continue;
        try {
          const parsed = JSON.parse(payload) as {
            candidates?: Array<{
              content?: { parts?: Array<{ text?: string }> };
            }>;
          };
          const chunk = parsed.candidates?.[0]?.content?.parts?.[0]?.text;
          if (chunk) {
            if (!receivedFirstToken) {
              receivedFirstToken = true;
              clearTimeout(ttftTimer);
              emitPrefixOnce();
            }
            onToken(sanitizeStreamChunk(chunk), false);
          }
        } catch {
          // Ignore partial SSE JSON
        }
      }
    }

    clearTimers();
    if (receivedFirstToken) {
      onToken("", true);
      return true;
    }
    return false;
  } catch {
    clearTimers();
    if (receivedFirstToken && !signal.aborted) {
      onToken("", true);
      return true;
    }
    return signal.aborted;
  }
}

export async function streamTextChunks(
  rawText: string,
  signal: AbortSignal,
  chunkDelayMs: number,
  onToken: (token: string, last: boolean) => void
): Promise<void> {
  const normalized = normalizeForSpeech(rawText);
  const chunks = splitWordChunks(normalized);
  for (let i = 0; i < chunks.length; i++) {
    if (signal.aborted) return;
    const chunk = chunks[i] ?? "";
    const isLast = i === chunks.length - 1;
    onToken(chunk, isLast);
    if (!isLast && chunkDelayMs > 0) {
      try {
        await sleep(chunkDelayMs, signal);
      } catch {
        return;
      }
    }
  }
}

export async function streamCallerReply(params: {
  plan: CallerTurnPlan;
  env: LlmGatewayEnv;
  signal: AbortSignal;
  chunkDelayMs?: number;
  ttftTimeoutMs?: number;
  totalTimeoutMs?: number;
  onToken: (token: string, last: boolean) => void;
}): Promise<"groq" | "gemini" | "scripted-fallback"> {
  const { plan, env, signal, onToken } = params;
  const chunkDelayMs = params.chunkDelayMs ?? 30;
  const totalTimeoutMs = params.totalTimeoutMs ?? STREAM_TOTAL_TIMEOUT_MS;
  const groqTtftMs = params.ttftTimeoutMs ?? GROQ_TTFT_TIMEOUT_MS;
  const geminiTtftMs = params.ttftTimeoutMs ?? GEMINI_TTFT_TIMEOUT_MS;
  let prefixEmitted = false;

  const emitPrefixOnce = () => {
    if (prefixEmitted) return;
    const prefix = formatRequiredFactsPrefix(plan.requiredPhrases);
    if (prefix) {
      onToken(prefix, false);
    }
    prefixEmitted = true;
  };

  if (env.GROQ_API_KEY && env.GROQ_API_KEY.trim().length > 0) {
    const ok = await tryGroqStream(
      env.GROQ_API_KEY.trim(),
      plan,
      signal,
      groqTtftMs,
      totalTimeoutMs,
      emitPrefixOnce,
      onToken
    );
    if (ok || signal.aborted) return "groq";
  }

  if (env.GEMINI_API_KEY && env.GEMINI_API_KEY.trim().length > 0) {
    const ok = await tryGeminiStream(
      env.GEMINI_API_KEY.trim(),
      plan,
      signal,
      geminiTtftMs,
      totalTimeoutMs,
      emitPrefixOnce,
      onToken
    );
    if (ok || signal.aborted) return "gemini";
  }

  let fallbackText = normalizeForSpeech(plan.deterministicReply);
  if (prefixEmitted && plan.requiredPhrases.length > 0) {
    const rawPrefix = `${plan.requiredPhrases.join(", ")}. `;
    const normalizedPrefix = formatRequiredFactsPrefix(plan.requiredPhrases);
    if (fallbackText.startsWith(normalizedPrefix)) {
      fallbackText = fallbackText.slice(normalizedPrefix.length);
    } else if (fallbackText.startsWith(rawPrefix)) {
      fallbackText = fallbackText.slice(rawPrefix.length);
    }
  }
  await streamTextChunks(fallbackText, signal, chunkDelayMs, onToken);
  return "scripted-fallback";
}
