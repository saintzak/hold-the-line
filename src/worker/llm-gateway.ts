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

/** Removes [[L,C,H,S]] tags wherever the model puts them, so none reach TTS. */
export function createRevealTagParser(
  onTags: (keys: FactKey[]) => void,
  onSpoken: (chunk: string) => void
): RevealTagParser {
  let buffer = "";
  let tagsEmitted = false;
  let endsWithSpace = true;
  let trimNext = false;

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

  const speak = (text: string) => {
    const out = trimNext && endsWithSpace ? text.trimStart() : text;
    if (!out) return;
    trimNext = false;
    endsWithSpace = /\s$/.test(out);
    onSpoken(out);
  };

  return {
    push(chunk: string) {
      buffer += chunk;
      while (buffer.length > 0) {
        const open = buffer.indexOf("[");
        if (open !== 0) {
          const end = open < 0 ? buffer.length : open;
          speak(buffer.slice(0, end));
          buffer = buffer.slice(end);
          continue;
        }
        if (buffer.length === 1) return;
        if (buffer[1] !== "[") {
          speak("[");
          buffer = buffer.slice(1);
          continue;
        }
        const close = buffer.indexOf("]]");
        if (close >= 0) {
          parseAndEmit(buffer.slice(2, close));
          buffer = buffer.slice(close + 2);
          trimNext = true;
          continue;
        }
        if (buffer.length <= 20) return;
        buffer = buffer.slice(2);
      }
    },
    finish() {
      // What is left can only be an unfinished tag, which must not be voiced.
      buffer = "";
    }
  };
}

const SPOKEN_DIGITS: Record<string, string> = {
  zero: "0",
  oh: "0",
  one: "1",
  two: "2",
  three: "3",
  four: "4",
  five: "5",
  six: "6",
  seven: "7",
  eight: "8",
  nine: "9"
};
const ECHO_BUFFER_LIMIT = 200;

function toComparable(text: string): string {
  return text
    .toLowerCase()
    .replace(
      /\b(zero|oh|one|two|three|four|five|six|seven|eight|nine)\b/g,
      (word) => SPOKEN_DIGITS[word] ?? word
    )
    .replace(/[^a-z0-9]/g, "");
}

/**
 * Drops opening sentences that repeat facts the caller has just said aloud.
 * Only the start is held back, while the spoken facts are still playing.
 */
export function createEchoFilter(
  spokenPhrases: string[],
  onToken: (token: string, last: boolean) => void
): (token: string, last: boolean) => void {
  const facts = spokenPhrases
    .flatMap((phrase) => phrase.split(","))
    .map(toComparable)
    .filter((fact) => fact.length >= 7);
  const isEcho = (sentence: string) => {
    const comparable = toComparable(sentence);
    return facts.some((fact) => comparable.includes(fact));
  };
  let buffer = "";
  let passing = false;

  return (token, last) => {
    if (passing) {
      onToken(token, last);
      return;
    }
    buffer += token;
    for (;;) {
      const sentence = /^\s*[^.!?]*[.!?]+(?=\s)/.exec(buffer)?.[0];
      if (!sentence) break;
      if (!isEcho(sentence)) {
        passing = true;
        break;
      }
      buffer = buffer.slice(sentence.length).trimStart();
    }
    if (last && !passing && isEcho(buffer)) {
      buffer = "";
    }
    if (passing || last || buffer.length > ECHO_BUFFER_LIMIT) {
      passing = true;
      onToken(buffer, last);
      buffer = "";
    }
  };
}

export const STREAM_TOTAL_TIMEOUT_MS = 8_000;
const GROQ_TTFT_TIMEOUT_MS = 1_200;
const GEMINI_TTFT_TIMEOUT_MS = 2_000;
const GEMINI_HEDGE_DELAY_MS = 750;
// Gemini limits requests per model, so the backup has its own daily allowance.
const GEMINI_PRIMARY_MODEL = "gemini-3.5-flash-lite";
const GEMINI_BACKUP_MODEL = "gemini-3.1-flash-lite";
const PROVIDER_COOLDOWN_MS = 60_000;
const providerCooldowns = {
  groqUntil: 0,
  geminiPrimaryUntil: 0,
  geminiBackupUntil: 0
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
  providerCooldowns.geminiPrimaryUntil = 0;
  providerCooldowns.geminiBackupUntil = 0;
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
  hedgeDelayMs: number,
  onToken: (token: string, last: boolean) => void,
  onRevealTags?: (keys: FactKey[]) => void
): Promise<boolean> {
  const primaryReady = Date.now() >= providerCooldowns.geminiPrimaryUntil;
  if (!primaryReady && Date.now() < providerCooldowns.geminiBackupUntil) {
    return false;
  }

  const streamController = new AbortController();
  const attempts: AbortController[] = [];
  let winner: AbortController | null = null;
  let receivedFirstToken = false;
  const tagParser = createRevealTagParser(
    (keys) => onRevealTags?.(keys),
    (spoken) => {
      if (!receivedFirstToken) {
        receivedFirstToken = true;
        clearTimeout(ttftTimer);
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

  const acceptChunk = (from: AbortController, chunk: string): boolean => {
    if (winner === null) {
      winner = from;
      for (const other of attempts) {
        if (other !== from) other.abort();
      }
    }
    if (winner !== from) return false;
    tagParser.push(sanitizeStreamChunk(chunk));
    return true;
  };

  const runAttempt = async (model: string): Promise<void> => {
    const attempt = new AbortController();
    attempts.push(attempt);
    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`;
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
        signal: AbortSignal.any([
          signal,
          streamController.signal,
          attempt.signal
        ])
      });

      if (!res.ok || !res.body) {
        // 503 is a passing overload, so the model is asked again on the next turn.
        if (res.status !== 503 && shouldCooldownStatus(res.status)) {
          const until = Date.now() + PROVIDER_COOLDOWN_MS;
          if (model === GEMINI_BACKUP_MODEL) providerCooldowns.geminiBackupUntil = until;
          else providerCooldowns.geminiPrimaryUntil = until;
        }
        return;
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
          let chunk: string | undefined;
          try {
            const parsed = JSON.parse(payload) as {
              candidates?: Array<{
                content?: { parts?: Array<{ text?: string }> };
              }>;
            };
            chunk = parsed.candidates?.[0]?.content?.parts?.[0]?.text;
          } catch {
            // Ignore partial SSE JSON
          }
          if (chunk && !acceptChunk(attempt, chunk)) return;
        }
      }
    } catch {
      // Aborted or dropped attempt; the other attempt or the scripted reply takes over
    }
  };

  let backup: Promise<void> | null = null;
  const startBackup = () => {
    if (
      backup === null &&
      winner === null &&
      !signal.aborted &&
      !streamController.signal.aborted &&
      Date.now() >= providerCooldowns.geminiBackupUntil
    ) {
      backup = runAttempt(GEMINI_BACKUP_MODEL);
    }
  };

  if (primaryReady) {
    const hedgeTimer = setTimeout(startBackup, hedgeDelayMs);
    await runAttempt(GEMINI_PRIMARY_MODEL);
    clearTimeout(hedgeTimer);
  }
  // The primary was refused or gave nothing: ask the backup without waiting.
  startBackup();
  if (backup) await backup;

  clearTimeout(ttftTimer);
  clearTimeout(totalTimer);
  tagParser.finish();
  if (receivedFirstToken && !signal.aborted) {
    onToken("", true);
    return true;
  }
  return signal.aborted;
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
  hedgeDelayMs?: number;
  onToken: (token: string, last: boolean) => void;
  onRevealTags?: (keys: FactKey[]) => void;
}): Promise<"groq" | "gemini" | "scripted-fallback"> {
  const { plan, env, signal, onToken, onRevealTags } = params;
  const chunkDelayMs = params.chunkDelayMs ?? 30;
  const totalTimeoutMs = params.totalTimeoutMs ?? STREAM_TOTAL_TIMEOUT_MS;
  const groqTtftMs = params.ttftTimeoutMs ?? GROQ_TTFT_TIMEOUT_MS;
  const geminiTtftMs = params.ttftTimeoutMs ?? GEMINI_TTFT_TIMEOUT_MS;
  const hedgeDelayMs = params.hedgeDelayMs ?? GEMINI_HEDGE_DELAY_MS;
  const groqKey = env.GROQ_API_KEY?.trim();
  const geminiKey = env.GEMINI_API_KEY?.trim();

  // The facts the dispatcher just asked for are fixed text, so speak them now
  // and let the model fill in the rest of the sentence.
  const prefix = formatRequiredFactsPrefix(plan.requiredPhrases);
  const prefixEmitted = Boolean(prefix && (groqKey || geminiKey));
  if (prefixEmitted) {
    onToken(prefix, false);
  }
  const onReplyToken = prefixEmitted
    ? createEchoFilter(plan.requiredPhrases, onToken)
    : onToken;

  if (groqKey) {
    const ok = await tryGroqStream(
      groqKey,
      plan,
      signal,
      groqTtftMs,
      totalTimeoutMs,
      onReplyToken,
      onRevealTags
    );
    if (ok || signal.aborted) return "groq";
  }

  if (geminiKey) {
    const ok = await tryGeminiStream(
      geminiKey,
      plan,
      signal,
      geminiTtftMs,
      totalTimeoutMs,
      hedgeDelayMs,
      onReplyToken,
      onRevealTags
    );
    if (ok || signal.aborted) return "gemini";
  }

  const fallbackText = formatPhoneDigitsForSpeech(
    normalizeForSpeech(plan.deterministicReply)
  );
  await streamTextChunks(fallbackText, signal, chunkDelayMs, onReplyToken);
  return "scripted-fallback";
}
