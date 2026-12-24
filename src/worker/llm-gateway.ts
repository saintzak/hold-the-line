import type { FactKey } from "../shared/protocol";
import type { CallerTurnPlan } from "./scenario-engine";

export interface LlmGatewayEnv {
  GROQ_API_KEY?: string;
  GEMINI_API_KEY?: string;
}

const DIGIT_WORDS: Record<string, string> = {
  "0": "zero",
  "1": "one",
  "2": "two",
  "3": "three",
  "4": "four",
  "5": "five",
  "6": "six",
  "7": "seven",
  "8": "eight",
  "9": "nine"
};

export function formatPhoneDigitsForSpeech(text: string): string {
  return text.replace(/\b(\d{3})-(\d{4})\b/g, (_match, area: string, line: string) => {
    const first = area
      .split("")
      .map((d) => DIGIT_WORDS[d] ?? d)
      .join(" ");
    const second = line
      .split("")
      .map((d) => DIGIT_WORDS[d] ?? d)
      .join(" ");
    return `${first}, ${second}`;
  });
}

const TAG_KEY_MAP: Record<string, FactKey> = {
  L: "location",
  C: "callback",
  H: "hazard",
  S: "safetyDirective"
};

export interface RevealTagParser {
  push: (chunk: string) => void;
  finish: () => void;
}

export function createRevealTagParser(
  onTags: (keys: FactKey[]) => void,
  onSpoken: (chunk: string) => void
): RevealTagParser {
  let state: "init" | "buffering" | "passthrough" = "init";
  let buffer = "";
  let tagsEmitted = false;

  const parseAndEmit = (tagBody: string) => {
    if (tagsEmitted) return;
    const keys: FactKey[] = [];
    for (const token of tagBody.toUpperCase().split(/[^A-Z]+/)) {
      const mapped = TAG_KEY_MAP[token];
      if (mapped && !keys.includes(mapped)) {
        keys.push(mapped);
      }
    }
    if (keys.length > 0) {
      tagsEmitted = true;
      onTags(keys);
    }
  };

  return {
    push(chunk: string) {
      if (!chunk) return;
      if (state === "passthrough") {
        onSpoken(chunk);
        return;
      }

      buffer += chunk;

      if (state === "init") {
        const trimmedStart = buffer.trimStart();
        if (trimmedStart.length === 0) {
          return;
        }
        if (trimmedStart[0] !== "[") {
          state = "passthrough";
          const out = buffer;
          buffer = "";
          onSpoken(out);
          return;
        }
        buffer = trimmedStart;
        state = "buffering";
      }

      if (state === "buffering") {
        if (buffer.length >= 2 && buffer[1] !== "[") {
          state = "passthrough";
          const out = buffer;
          buffer = "";
          onSpoken(out);
          return;
        }
        const closeIdx = buffer.indexOf("]]");
        if (closeIdx >= 0) {
          const inner = buffer.slice(2, closeIdx);
          const rest = buffer.slice(closeIdx + 2).replace(/^\s+/, "");
          buffer = "";
          state = "passthrough";
          parseAndEmit(inner);
          if (rest.length > 0) {
            onSpoken(rest);
          }
          return;
        }
        if (buffer.length > 20) {
          state = "passthrough";
          const out = buffer;
          buffer = "";
          onSpoken(out);
        }
      }
    },
    finish() {
      if (state === "buffering" && buffer.length > 0) {
        const closeIdx = buffer.indexOf("]]");
        if (closeIdx >= 0) {
          const inner = buffer.slice(2, closeIdx);
          const rest = buffer.slice(closeIdx + 2).replace(/^\s+/, "");
          buffer = "";
          state = "passthrough";
          parseAndEmit(inner);
          if (rest.length > 0) {
            onSpoken(rest);
          }
          return;
        }
        // Drop incomplete bracket prefix rather than voicing raw syntax
        buffer = "";
        state = "passthrough";
        return;
      }
      if (buffer.length > 0) {
        const out = buffer;
        buffer = "";
        state = "passthrough";
        onSpoken(out);
      }
    }
  };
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
  return `${requiredPhrases
    .map((p) => formatPhoneDigitsForSpeech(normalizeForSpeech(p)))
    .join(", ")}. `;
}

async function tryGroqStream(
  apiKey: string,
  plan: CallerTurnPlan,
  signal: AbortSignal,
  ttftTimeoutMs: number,
  totalTimeoutMs: number,
  emitPrefixOnce: () => void,
  onToken: (token: string, last: boolean) => void,
  onRevealTags?: (keys: FactKey[]) => void
): Promise<boolean> {
  if (Date.now() < providerCooldowns.groqUntil) {
    return false;
  }

  const streamController = new AbortController();
  const combinedSignal = AbortSignal.any([signal, streamController.signal]);
  let receivedFirstToken = false;
  const tagParser = createRevealTagParser(
    (keys) => onRevealTags?.(keys),
    (spoken) => {
      if (!receivedFirstToken) {
        receivedFirstToken = true;
        clearTimeout(ttftTimer);
        emitPrefixOnce();
      }
      onToken(spoken, false);
    }
  );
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
          tagParser.finish();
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
            tagParser.push(sanitizeStreamChunk(chunk));
          }
        } catch {
          // Ignore malformed SSE keepalive frames
        }
      }
    }

    clearTimers();
    tagParser.finish();
    if (receivedFirstToken) {
      onToken("", true);
      return true;
    }
    return false;
  } catch {
    clearTimers();
    tagParser.finish();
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
  onToken: (token: string, last: boolean) => void,
  onRevealTags?: (keys: FactKey[]) => void
): Promise<boolean> {
  if (Date.now() < providerCooldowns.geminiUntil) {
    return false;
  }

  const streamController = new AbortController();
  const combinedSignal = AbortSignal.any([signal, streamController.signal]);
  let receivedFirstToken = false;
  const tagParser = createRevealTagParser(
    (keys) => onRevealTags?.(keys),
    (spoken) => {
      if (!receivedFirstToken) {
        receivedFirstToken = true;
        clearTimeout(ttftTimer);
        emitPrefixOnce();
      }
      onToken(spoken, false);
    }
  );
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
            tagParser.push(sanitizeStreamChunk(chunk));
          }
        } catch {
          // Ignore partial SSE JSON
        }
      }
    }

    clearTimers();
    tagParser.finish();
    if (receivedFirstToken) {
      onToken("", true);
      return true;
    }
    return false;
  } catch {
    clearTimers();
    tagParser.finish();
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
  onRevealTags?: (keys: FactKey[]) => void;
}): Promise<"groq" | "gemini" | "scripted-fallback"> {
  const { plan, env, signal, onToken, onRevealTags } = params;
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
      onToken,
      onRevealTags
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
      onToken,
      onRevealTags
    );
    if (ok || signal.aborted) return "gemini";
  }

  let fallbackText = formatPhoneDigitsForSpeech(normalizeForSpeech(plan.deterministicReply));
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
