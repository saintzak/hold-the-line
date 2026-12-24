import type {
  ConversationRelayInboundMessage,
  ConversationRelayOutboundMessage,
  ScenarioId
} from "../../shared/protocol";
import { playDispatchChime, playDtmfTone } from "./audio";

export interface SimulatorStatus {
  connected: boolean;
  callerSpeaking: boolean;
  ttsSupported: boolean;
  sttSupported: boolean;
  micListening: boolean;
  muted: boolean;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onspeechstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

function getSpeechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

function splitSentences(phrase: string): string[] {
  const raw = phrase
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (raw.length > 0) return raw;
  return [phrase];
}

function pickEnglishVoice(): SpeechSynthesisVoice | null {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) {
    return null;
  }
  const voices = window.speechSynthesis.getVoices();
  return (
    voices.find((v) => /^en[-_]US/i.test(v.lang) && v.localService) ??
    voices.find((v) => /^en[-_]/i.test(v.lang)) ??
    null
  );
}

export class LocalConversationRelaySimulator {
  private ws: WebSocket | null = null;
  private textBuffer = "";
  private activeSpokenText = "";
  private activeSpeechStartedAt = 0;
  private activeCharIndex = 0;
  private activePanicLevel = 88;
  private callerSpeaking = false;
  private muted = false;
  private currentUtterance: SpeechSynthesisUtterance | null = null;
  private speechQueue: string[] = [];
  private speechWatchdog: ReturnType<typeof setTimeout> | null = null;
  private recognition: SpeechRecognitionLike | null = null;
  private micListening = false;
  private pttTranscript = "";
  private pttMode = false;
  private readonly onStatus: (status: SimulatorStatus) => void;
  private readonly onEnded: (reason?: string) => void;
  private readonly onError?: (message: string) => void;
  private manualDisconnect = false;

  constructor(
    onStatus: (status: SimulatorStatus) => void,
    onEnded: (reason?: string) => void,
    onError?: (message: string) => void
  ) {
    this.onStatus = onStatus;
    this.onEnded = onEnded;
    this.onError = onError;
  }

  private emitStatus(): void {
    this.onStatus({
      connected: this.ws?.readyState === WebSocket.OPEN,
      callerSpeaking: this.callerSpeaking,
      ttsSupported:
        typeof window !== "undefined" && "speechSynthesis" in window,
      sttSupported: getSpeechRecognitionCtor() !== null,
      micListening: this.micListening,
      muted: this.muted
    });
  }

  setPanicLevel(panicLevel: number): void {
    this.activePanicLevel = panicLevel;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted && typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    this.emitStatus();
  }

  connect(boardId: string, scenarioId: ScenarioId): void {
    this.disconnect(false);
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${protocol}//${window.location.host}/ws/relay?mode=sim&boardId=${encodeURIComponent(
      boardId
    )}&scenarioId=${encodeURIComponent(scenarioId)}`;

    const socket = new WebSocket(url);
    this.ws = socket;
    this.manualDisconnect = false;
    let opened = false;
    let errorReported = false;

    const reportConnectFailure = () => {
      if (opened || this.manualDisconnect || errorReported) return;
      errorReported = true;
      this.onError?.("Simulator relay could not connect. Please retry.");
    };

    socket.onopen = () => {
      opened = true;
      playDispatchChime("connect");
      this.send({
        type: "setup",
        sessionId: `sim-session-${boardId}`,
        accountSid: "SIM_ACCOUNT_LOCAL",
        callSid: `SIM_CALL_${boardId}_${Date.now()}`,
        from: "sim:caller",
        to: "sim:911-cad",
        customParameters: {
          boardId,
          scenarioId,
          mode: "sim"
        }
      });
      this.emitStatus();
    };

    socket.onmessage = (event) => {
      if (typeof event.data !== "string") return;
      let msg: ConversationRelayOutboundMessage;
      try {
        msg = JSON.parse(event.data) as ConversationRelayOutboundMessage;
      } catch {
        return;
      }

      if (msg.type === "text") {
        this.textBuffer += msg.token;
        if (msg.last) {
          const phrase = this.textBuffer.trim();
          this.textBuffer = "";
          if (phrase.length > 0) {
            this.speakPhrase(phrase);
          }
        }
        return;
      }

      if (msg.type === "end") {
        this.stopSpeech();
        playDispatchChime("end");
        this.onEnded(msg.handoffData);
        this.disconnect(false);
      }
    };

    socket.onerror = () => {
      reportConnectFailure();
    };

    socket.onclose = () => {
      reportConnectFailure();
      this.stopSpeech();
      this.stopMic();
      this.ws = null;
      this.emitStatus();
    };

    this.emitStatus();
  }

  private clearWatchdog(): void {
    if (this.speechWatchdog) {
      clearTimeout(this.speechWatchdog);
      this.speechWatchdog = null;
    }
  }

  private speakPhrase(phrase: string): void {
    this.stopSpeech();
    const rate =
      this.activePanicLevel >= 68
        ? 1.24
        : this.activePanicLevel >= 40
          ? 1.12
          : 1.0;
    const words = phrase.split(/\s+/).filter(Boolean).length;
    const estDurationMs = Math.max(2500, Math.round((words * 420) / rate) + 1500);

    this.activeSpokenText = phrase;
    this.activeSpeechStartedAt = performance.now();
    this.activeCharIndex = 0;
    this.callerSpeaking = true;
    this.emitStatus();

    this.speechWatchdog = setTimeout(() => {
      this.speechQueue = [];
      this.currentUtterance = null;
      this.callerSpeaking = false;
      this.activeSpokenText = "";
      this.activeCharIndex = 0;
      this.emitStatus();
    }, estDurationMs);

    if (
      this.muted ||
      typeof window === "undefined" ||
      !("speechSynthesis" in window)
    ) {
      return;
    }

    this.speechQueue = splitSentences(phrase);
    this.speakNextChunk(rate);
  }

  private speakNextChunk(rate: number): void {
    if (
      this.muted ||
      typeof window === "undefined" ||
      !("speechSynthesis" in window)
    ) {
      return;
    }
    const nextChunk = this.speechQueue.shift();
    if (!nextChunk) {
      this.clearWatchdog();
      this.currentUtterance = null;
      this.callerSpeaking = false;
      this.activeSpokenText = "";
      this.activeCharIndex = 0;
      this.emitStatus();
      return;
    }

    const utterance = new SpeechSynthesisUtterance(nextChunk);
    const preferredVoice = pickEnglishVoice();
    if (preferredVoice) {
      utterance.voice = preferredVoice;
    }
    utterance.rate = rate;
    utterance.pitch = this.activePanicLevel >= 68 ? 1.06 : 1.0;

    const chunkStartIdx = this.activeSpokenText.indexOf(nextChunk);
    utterance.onboundary = (ev) => {
      if (typeof ev.charIndex === "number" && chunkStartIdx >= 0) {
        this.activeCharIndex = Math.min(
          this.activeSpokenText.length,
          chunkStartIdx + ev.charIndex
        );
      }
    };
    utterance.onend = () => {
      if (this.currentUtterance !== utterance) return;
      this.speakNextChunk(rate);
    };
    utterance.onerror = () => {
      if (this.currentUtterance !== utterance) return;
      this.clearWatchdog();
      this.speechQueue = [];
      this.currentUtterance = null;
      this.callerSpeaking = false;
      this.activeSpokenText = "";
      this.activeCharIndex = 0;
      this.emitStatus();
    };

    this.currentUtterance = utterance;
    window.speechSynthesis.speak(utterance);
  }

  private computeSpokenPrefix(): { prefix: string; durationMs: number } {
    if (!this.activeSpokenText) {
      return { prefix: "", durationMs: 0 };
    }
    const elapsedMs = Math.max(
      0,
      Math.round(performance.now() - this.activeSpeechStartedAt)
    );
    const words = this.activeSpokenText.split(/\s+/).filter(Boolean);
    const estTotalMs = Math.max(1200, words.length * 360);
    const ratio = Math.min(0.95, Math.max(0.08, elapsedMs / estTotalMs));
    const estimatedIdx = Math.floor(this.activeSpokenText.length * ratio);
    const cutIdx = Math.max(this.activeCharIndex, estimatedIdx);
    const slice = this.activeSpokenText.slice(0, cutIdx).trimEnd();
    const lastSpace = slice.lastIndexOf(" ");
    const cleanSlice =
      lastSpace > 8 ? slice.slice(0, lastSpace) : slice || words[0] || "";
    return {
      prefix: `${cleanSlice}...`,
      durationMs: elapsedMs
    };
  }

  private stopSpeech(): void {
    this.clearWatchdog();
    this.speechQueue = [];
    this.currentUtterance = null;
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    this.callerSpeaking = false;
    this.activeSpokenText = "";
    this.activeCharIndex = 0;
    this.emitStatus();
  }

  bargeIn(): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    if (!this.callerSpeaking && !this.textBuffer) return false;

    const { prefix, durationMs } = this.computeSpokenPrefix();
    const fallbackBuffer = this.textBuffer.trim();
    this.textBuffer = "";
    this.stopSpeech();

    this.send({
      type: "interrupt",
      utteranceUntilInterrupt: prefix || fallbackBuffer,
      durationUntilInterruptMs: durationMs
    });
    return true;
  }

  sendDispatcherUtterance(utterance: string): void {
    const trimmed = utterance.trim();
    if (!trimmed || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (this.callerSpeaking || this.textBuffer.length > 0) {
      this.bargeIn();
    }
    this.send({
      type: "prompt",
      voicePrompt: trimmed,
      last: true,
      lang: "en-US",
      confidence: 0.96
    });
  }

  sendDtmf(digit: string): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    playDtmfTone(digit);
    this.send({
      type: "dtmf",
      digit
    });
  }

  startPtt(): void {
    if (this.callerSpeaking || this.textBuffer.length > 0) {
      this.bargeIn();
    }
    if (this.micListening) return;
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return;

    const recognition = new Ctor();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = "en-US";
    this.pttTranscript = "";
    this.pttMode = true;

    recognition.onstart = () => {
      this.micListening = true;
      this.emitStatus();
    };
    recognition.onresult = (event) => {
      const chunks: string[] = [];
      for (let i = 0; i < event.results.length; i++) {
        const res = event.results[i];
        const part = res?.[0]?.transcript?.trim();
        if (part) chunks.push(part);
      }
      this.pttTranscript = chunks.join(" ").trim();
    };
    recognition.onerror = () => {
      this.pttMode = false;
      this.micListening = false;
      this.emitStatus();
    };
    recognition.onend = () => {
      const captured = this.pttTranscript.trim();
      const wasPtt = this.pttMode;
      this.pttMode = false;
      this.pttTranscript = "";
      this.micListening = false;
      this.recognition = null;
      this.emitStatus();
      if (wasPtt && captured.length > 0) {
        this.sendDispatcherUtterance(captured);
      }
    };

    this.recognition = recognition;
    recognition.start();
  }

  stopPtt(): void {
    if (this.recognition) {
      try {
        this.recognition.stop();
      } catch {
        this.micListening = false;
        this.emitStatus();
      }
    }
  }

  toggleMic(): void {
    if (this.micListening) {
      this.stopMic();
      return;
    }
    this.startPtt();
  }

  stopMic(): void {
    this.pttMode = false;
    this.pttTranscript = "";
    if (this.recognition) {
      try {
        this.recognition.stop();
      } catch {
        // Ignore already stopped recognition
      }
      this.recognition = null;
    }
    this.micListening = false;
    this.emitStatus();
  }

  private send(msg: ConversationRelayInboundMessage): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify(msg));
  }

  disconnect(playChime = true): void {
    this.manualDisconnect = true;
    this.stopSpeech();
    this.stopMic();
    this.textBuffer = "";
    if (this.ws) {
      try {
        this.ws.close(1000, "Client hangup");
      } catch {
        // Ignore close error
      }
      this.ws = null;
    }
    if (playChime) {
      playDispatchChime("end");
    }
    this.emitStatus();
  }
}
