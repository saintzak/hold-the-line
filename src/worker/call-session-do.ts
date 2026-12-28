import { DurableObject } from "cloudflare:workers";
import type {
  BoardInboundMessage,
  BoardOutboundMessage,
  ConversationRelayInboundMessage,
  ConversationRelayOutboundMessage,
  ScenarioId,
  SessionMode,
  SessionSnapshot
} from "../shared/protocol";
import type { AppEnv } from "./budget-guard-do";
import { extractDispatcherIntent, isNoisePrompt } from "./intent-extractor";
import {
  normalizeForSpeech,
  streamCallerReply,
  streamTextChunks
} from "./llm-gateway";
import {
  MAX_LLM_TURNS_PER_SESSION,
  appendCallerToken,
  applyAiFactUnlocks,
  applyDispatcherPrompt,
  applyDtmf,
  applyInterrupt,
  applyTick,
  beginOpeningMonologueTurn,
  buildNarratorCoachingTip,
  completeSession,
  createInitialState,
  discardUnheardCallerTurn,
  finalizeCallerTurn,
  sanitizeDispatcherPrompt,
  startSession,
  type CallerTurnPlan
} from "./scenario-engine";
import { getScenario } from "./scenarios";

const RETENTION_PURGE_MS = 24 * 60 * 60 * 1000;
// Long enough to say "911, what is your emergency?" and for Twilio to report it.
const OPENING_ANSWER_WINDOW_MS = 4_500;
// An interruption this short means the reply never became audible.
const UNHEARD_REPLY_MAX_MS = 300;
// Talking over the first words of the opening line is a collision, not a barge-in.
const OPENING_COLLISION_MAX_MS = 1_500;
// Later than this, a zero-length interruption is about a reply that already played.
const UNHEARD_REPORT_WINDOW_MS = 3_000;
// Upper bounds, in case the event that ends the dispatcher's turn never arrives.
const DISPATCHER_SPEECH_MAX_MS = 10_000;
const DISPATCHER_WORDS_WAIT_MS = 3_000;
const GREETING_CONTINUES_MS = 1_500;
// Speech end is an estimate that starts before the audio does.
const CUE_QUIET_MARGIN_MS = 1_500;
const SIREN_CUE = "siren-approach.mp3";

export class CallSessionDO extends DurableObject<AppEnv> {
  private activeGenerationAbort: AbortController | null = null;
  private stateCache: SessionSnapshot | null = null;
  private pendingReply: {
    turnId: string;
    requiredPhrases: string[];
    tokenSent: boolean;
    unheard: boolean;
    openingStartedAtMs?: number;
    unprompted?: boolean;
    sentAtMs?: number;
  } | null = null;
  private dispatcherSpeakingUntilMs = 0;
  private pendingCue: string | null = null;

  constructor(ctx: DurableObjectState, env: AppEnv) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS session_state (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS session_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
      `);
      this.ctx.setWebSocketAutoResponse(
        new WebSocketRequestResponsePair("ping", "pong")
      );
    });
  }

  private hasStoredSession(): boolean {
    if (this.stateCache) {
      return true;
    }
    const row = this.ctx.storage.sql
      .exec<{ id: number }>("SELECT id FROM session_state WHERE id = 1")
      .toArray()[0];
    return Boolean(row);
  }

  private getMeta(key: string): string | null {
    const row = this.ctx.storage.sql
      .exec<{ value: string }>(
        "SELECT value FROM session_meta WHERE key = ?",
        key
      )
      .toArray()[0];
    return row?.value ?? null;
  }

  private setMeta(key: string, value: string | null): void {
    if (value === null) {
      this.ctx.storage.sql.exec("DELETE FROM session_meta WHERE key = ?", key);
      return;
    }
    this.ctx.storage.sql.exec(
      `INSERT INTO session_meta (key, value)
       VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      key,
      value
    );
  }

  private getActiveLeaseId(): string | null {
    return this.getMeta("activeLeaseId");
  }

  private setActiveLeaseId(leaseId: string | null): void {
    this.setMeta("activeLeaseId", leaseId);
  }

  private getPendingTurnFullText(): string | null {
    return this.getMeta("pendingTurnFullText");
  }

  private setPendingTurnFullText(text: string | null): void {
    this.setMeta("pendingTurnFullText", text);
  }

  private getPublicOrigin(): string | null {
    return this.getMeta("publicOrigin");
  }

  private setPublicOrigin(origin: string | null): void {
    if (!origin) return;
    if (/^https?:\/\/[^/\s]+$/i.test(origin)) {
      this.setMeta("publicOrigin", origin);
    }
  }

  private getOpeningPendingUntilMs(): number | null {
    const raw = this.getMeta("openingPendingUntilMs");
    if (!raw) return null;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) ? parsed : null;
  }

  private setOpeningPendingUntilMs(untilMs: number | null): void {
    this.setMeta("openingPendingUntilMs", untilMs === null ? null : String(untilMs));
  }

  private buildHandoffData(
    state: SessionSnapshot,
    reason: string
  ): string {
    return JSON.stringify({
      reason,
      scenarioId: state.scenarioId,
      boardId: state.boardId,
      mode: state.mode,
      grade: state.debrief?.grade ?? "C",
      score: state.debrief?.totalScore ?? 0,
      tip: state.debrief ? buildNarratorCoachingTip(state.debrief) : "",
      escalated: Boolean(state.escalatedAtMs)
    });
  }

  private loadState(
    fallbackBoardId = "local-board-session",
    fallbackLinkCode = "000000",
    fallbackScenario: ScenarioId = "grease-fire-oak"
  ): SessionSnapshot {
    if (this.stateCache) {
      return this.stateCache;
    }
    const row = this.ctx.storage.sql
      .exec<{ json: string }>("SELECT json FROM session_state WHERE id = 1")
      .toArray()[0];
    if (row) {
      const parsed = JSON.parse(row.json) as SessionSnapshot;
      this.stateCache = parsed;
      return parsed;
    }
    const created = createInitialState(
      fallbackBoardId,
      fallbackLinkCode,
      fallbackScenario,
      "sim",
      Date.now()
    );
    this.saveState(created);
    return created;
  }

  private saveState(next: SessionSnapshot): void {
    this.stateCache = next;
    this.ctx.storage.sql.exec(
      `INSERT INTO session_state (id, json)
       VALUES (1, ?)
       ON CONFLICT(id) DO UPDATE SET json = excluded.json`,
      JSON.stringify(next)
    );
  }

  private sendBoard(message: BoardOutboundMessage): void {
    const encoded = JSON.stringify(message);
    for (const socket of this.ctx.getWebSockets("board")) {
      try {
        socket.send(encoded);
      } catch {
        // Ignore closed board client socket
      }
    }
  }

  private broadcastSnapshot(snapshot: SessionSnapshot): void {
    this.sendBoard({ type: "snapshot", snapshot });
  }

  private sendRelay(message: ConversationRelayOutboundMessage): void {
    const encoded = JSON.stringify(message);
    for (const socket of this.ctx.getWebSockets("relay")) {
      try {
        socket.send(encoded);
      } catch {
        // Ignore closed relay socket
      }
    }
  }

  private closeAllRelaySockets(code = 1000, reason = "Session ended"): void {
    for (const socket of this.ctx.getWebSockets("relay")) {
      try {
        socket.close(code, reason);
      } catch {
        // Ignore already closed relay socket
      }
    }
  }

  private abortActiveGeneration(): void {
    if (this.activeGenerationAbort) {
      this.activeGenerationAbort.abort();
      this.activeGenerationAbort = null;
    }
  }

  private async scheduleRetentionPurge(): Promise<void> {
    const purgeAtMs = Date.now() + RETENTION_PURGE_MS;
    this.setMeta("purgeAtMs", String(purgeAtMs));
    await this.ctx.storage.setAlarm(purgeAtMs);
  }

  private isDispatcherSpeaking(): boolean {
    return Date.now() < this.dispatcherSpeakingUntilMs;
  }

  /** Sends a sound effect only while the caller is quiet, because Twilio stops speech to play it. */
  private playCue(file: string): void {
    const snap = this.loadState();
    if (snap.status !== "ACTIVE") {
      this.pendingCue = null;
      return;
    }
    if (
      this.isDispatcherSpeaking() ||
      snap.activeCallerTurnId !== null ||
      Date.now() < (snap.speakingUntilMs ?? 0) + CUE_QUIET_MARGIN_MS
    ) {
      this.pendingCue = file;
      return;
    }
    this.sendCue(file);
  }

  private sendCue(file: string, leadsIntoSpeech = false): void {
    this.pendingCue = null;
    const publicOrigin = this.getPublicOrigin();
    if (this.loadState().mode === "sim" || !publicOrigin) return;
    this.sendRelay({
      type: "play",
      source: `${publicOrigin}/audio/${file}`,
      loop: 1,
      preemptible: !leadsIntoSpeech,
      ...(leadsIntoSpeech ? { interruptible: false as const } : {})
    });
  }

  private startOpeningMonologue(state: SessionSnapshot, nowMs: number): void {
    const begun = beginOpeningMonologueTurn(state, nowMs);
    this.pendingReply = {
      turnId: begun.turnId,
      requiredPhrases: [],
      tokenSent: true,
      unheard: false,
      sentAtMs: nowMs,
      openingStartedAtMs: nowMs
    };
    this.setPendingTurnFullText(begun.openingMonologue);
    this.saveState(begun.state);
    this.broadcastSnapshot(begun.state);
    const abort = new AbortController();
    this.activeGenerationAbort = abort;
    this.ctx.waitUntil(
      this.streamOpeningMonologue(
        begun.turnId,
        begun.openingMonologue,
        begun.state.mode,
        abort
      )
    );
  }

  /**
   * A greeting such as "911. What is your emergency?" can arrive as two prompts.
   * The second half belongs to the greeting, so the opening line must survive it.
   */
  private continueGreeting(fragment: string, nowMs: number): boolean {
    const prior = this.pendingReply;
    if (prior?.openingStartedAtMs === undefined) return false;
    const stillGreeting =
      prior.unheard || nowMs - prior.openingStartedAtMs < GREETING_CONTINUES_MS;
    const current = this.loadState();
    const { intents } = extractDispatcherIntent(
      fragment,
      getScenario(current.scenarioId)
    );
    const givesWork = intents.some(
      (intent) => intent.startsWith("ASK_") || intent === "SAFETY_DIRECTIVE"
    );
    if (!stillGreeting || givesWork) return false;

    const greeting = current.transcript.findLast(
      (entry) => entry.speaker === "dispatcher"
    );
    if (greeting) {
      greeting.text = sanitizeDispatcherPrompt(`${greeting.text} ${fragment}`);
    }
    if (prior.unheard) {
      this.startOpeningMonologue(current, nowMs);
    } else {
      this.saveState(current);
      this.broadcastSnapshot(current);
    }
    return true;
  }

  private async purgeExpiredSession(): Promise<void> {
    for (const socket of this.ctx.getWebSockets("board")) {
      try {
        socket.close(4404, "Session expired");
      } catch {
        // Ignore already closed board socket
      }
    }
    this.ctx.storage.sql.exec("DELETE FROM session_state;");
    this.ctx.storage.sql.exec("DELETE FROM session_meta;");
    this.stateCache = null;
    await this.ctx.storage.deleteAlarm();
  }

  private async releaseLiveLease(durationMs: number): Promise<void> {
    const leaseId = this.getActiveLeaseId();
    if (!leaseId) return;
    this.setActiveLeaseId(null);
    try {
      const guard = this.env.BUDGET_GUARD_DO.getByName("global-budget-guard");
      await guard.releaseLiveCall(leaseId, Math.ceil(durationMs / 1000));
    } catch {
      // Ignore lease cleanup failure
    }
  }

  async initSession(
    boardId: string,
    linkCode: string,
    scenarioId?: ScenarioId,
    mode: SessionMode = "sim"
  ): Promise<{ ok: true; snapshot: SessionSnapshot } | { ok: false; status: number }> {
    const row = this.ctx.storage.sql
      .exec<{ json: string }>("SELECT json FROM session_state WHERE id = 1")
      .toArray()[0];
    const existing = row ? (JSON.parse(row.json) as SessionSnapshot) : null;

    if (
      existing &&
      existing.status === "ACTIVE" &&
      this.ctx.getWebSockets("relay").length > 0
    ) {
      return { ok: false, status: 409 };
    }

    this.abortActiveGeneration();
    this.pendingReply = null;
    this.pendingCue = null;
    this.dispatcherSpeakingUntilMs = 0;
    this.setPendingTurnFullText(null);
    this.setActiveLeaseId(null);
    this.setOpeningPendingUntilMs(null);
    const scenario = getScenario(scenarioId ?? existing?.scenarioId);
    const effectiveLinkCode =
      linkCode && linkCode !== "000000"
        ? linkCode
        : existing?.linkCode || "000000";
    const created = createInitialState(
      boardId,
      effectiveLinkCode,
      scenario.id,
      mode,
      Date.now()
    );
    this.saveState(created);
    this.broadcastSnapshot(created);
    await this.scheduleRetentionPurge();
    return { ok: true, snapshot: created };
  }

  async getSnapshot(boardId: string): Promise<SessionSnapshot> {
    return this.loadState(boardId);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const boardId = url.searchParams.get("boardId") || "local-board-session";
    const linkCode = url.searchParams.get("linkCode") || "000000";
    const scenarioParam = url.searchParams.get("scenarioId") || undefined;
    const scenarioId = getScenario(scenarioParam).id;
    const rawMode = url.searchParams.get("mode") || "sim";
    if (
      rawMode !== "sim" &&
      rawMode !== "pstn" &&
      rawMode !== "webrtc" &&
      rawMode !== "outbound"
    ) {
      return new Response("Invalid session mode", { status: 400 });
    }
    const modeParam: SessionMode = rawMode;

    if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      if (!this.hasStoredSession()) {
        return new Response("Session not found", { status: 404 });
      }
      const originParam = url.searchParams.get("origin");
      if (originParam) {
        this.setPublicOrigin(originParam);
      } else if (!this.getPublicOrigin()) {
        const proto = url.protocol === "http:" ? "http:" : "https:";
        this.setPublicOrigin(`${proto}//${url.host}`);
      }
      const isRelay = url.pathname.endsWith("/relay");
      const role = isRelay ? "relay" : "board";
      const existing = this.loadState(boardId, linkCode, scenarioId);

      if (isRelay) {
        if (
          modeParam === "sim" &&
          existing.mode !== "sim" &&
          (existing.status !== "COMPLETED" ||
            this.ctx.getWebSockets("relay").length > 0)
        ) {
          return new Response(
            "Simulator cannot attach to a live telephony session.",
            { status: 403 }
          );
        }
        for (const oldRelay of this.ctx.getWebSockets("relay")) {
          try {
            oldRelay.send(
              JSON.stringify({
                type: "end",
                handoffData: "superseded"
              } satisfies ConversationRelayOutboundMessage)
            );
            oldRelay.close(4001, "Replaced by newer relay connection");
          } catch {
            // Ignore closed older relay socket
          }
        }
      }

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
      const tags = isRelay ? [role, `mode:${modeParam}`] : [role];
      this.ctx.acceptWebSocket(server, tags);

      if (!isRelay) {
        if (existing.linkCode && existing.linkCode !== "000000") {
          this.ctx.waitUntil(
            this.env.BUDGET_GUARD_DO.getByName(
              "global-budget-guard"
            ).refreshBoardLink(
              existing.linkCode,
              existing.boardId,
              existing.scenarioId
            )
          );
        }
        server.send(
          JSON.stringify({
            type: "snapshot",
            snapshot: { ...existing, serverNowMs: Date.now() }
          } satisfies BoardOutboundMessage)
        );
      } else if (existing.status === "IDLE") {
        const updated: SessionSnapshot = {
          ...existing,
          mode: modeParam,
          serverNowMs: Date.now()
        };
        this.saveState(updated);
      }

      return new Response(null, { status: 101, webSocket: client });
    }

    if (request.method === "POST" && url.pathname.endsWith("/init")) {
      const body = (await request.json().catch(() => ({}))) as {
        scenarioId?: ScenarioId;
        mode?: SessionMode;
        linkCode?: string;
        origin?: string;
      };
      if (body.origin || url.searchParams.get("origin")) {
        this.setPublicOrigin(body.origin ?? url.searchParams.get("origin"));
      } else if (!this.getPublicOrigin()) {
        const proto = url.protocol === "http:" ? "http:" : "https:";
        this.setPublicOrigin(`${proto}//${url.host}`);
      }
      const result = await this.initSession(
        boardId,
        body.linkCode ?? linkCode,
        body.scenarioId,
        body.mode ?? modeParam
      );
      if (!result.ok) {
        return Response.json(
          { error: "Active call in progress on this session." },
          { status: result.status }
        );
      }
      return Response.json({ snapshot: result.snapshot });
    }

    if (!this.hasStoredSession()) {
      return Response.json({ error: "Session not found." }, { status: 404 });
    }
    const snapshot = await this.getSnapshot(boardId);
    return Response.json({ snapshot: { ...snapshot, serverNowMs: Date.now() } });
  }

  private async streamOpeningMonologue(
    turnId: string,
    monologue: string,
    mode: SessionMode,
    abort: AbortController
  ): Promise<void> {
    this.setPendingTurnFullText(monologue);
    const delayMs = mode === "sim" ? 20 : 0;
    let accumulated = "";
    await streamTextChunks(monologue, abort.signal, delayMs, (token, last) => {
      if (abort.signal.aborted) return;
      accumulated += token;
      this.sendRelay({
        type: "text",
        token,
        last
      });
      const current = this.loadState();
      const next = appendCallerToken(current, turnId, token, last);
      this.stateCache = next;
      this.sendBoard({
        type: "caller_speech",
        turnId,
        text: accumulated,
        panicLevel: next.panicLevel,
        done: last
      });
      if (last) {
        this.saveState(next);
        this.broadcastSnapshot(next);
      }
    });

    if (!abort.signal.aborted) {
      const current = this.loadState();
      const updated = finalizeCallerTurn(current, turnId);
      this.saveState(updated);
      this.broadcastSnapshot(updated);
    }
    if (this.activeGenerationAbort === abort) {
      this.activeGenerationAbort = null;
    }
  }

  private async streamPlanTurn(
    plan: CallerTurnPlan,
    mode: SessionMode,
    abort: AbortController,
    promptReceivedAtMs: number,
    dispatcherText: string
  ): Promise<void> {
    const hasRemoteLlm = Boolean(
      this.env.GROQ_API_KEY?.trim() || this.env.GEMINI_API_KEY?.trim()
    );
    this.setPendingTurnFullText(
      hasRemoteLlm ? null : normalizeForSpeech(plan.deterministicReply)
    );
    const delayMs = mode === "sim" ? 22 : 0;
    let accumulated = "";
    // Requested facts are spoken before the model answers, so they are not AI latency.
    let latencyRecorded = hasRemoteLlm && plan.requiredPhrases.length > 0;

    await streamCallerReply({
      plan,
      env: this.env,
      signal: abort.signal,
      chunkDelayMs: delayMs,
      onRevealTags: (keys) => {
        if (abort.signal.aborted) return;
        const current = this.loadState();
        const unlocked = applyAiFactUnlocks(
          current,
          keys,
          dispatcherText,
          Date.now()
        );
        if (unlocked !== current) {
          this.saveState(unlocked);
          this.broadcastSnapshot(unlocked);
        }
      },
      onToken: (token, last) => {
        if (abort.signal.aborted) return;
        if (!latencyRecorded && token.length > 0) {
          latencyRecorded = true;
          const elapsedLatency = Math.max(0, Date.now() - promptReceivedAtMs);
          const snap = this.loadState();
          const nextLatencies = [...(snap.turnLatenciesMs ?? []), elapsedLatency];
          this.stateCache = { ...snap, turnLatenciesMs: nextLatencies };
        }
        accumulated += token;
        if (this.pendingReply?.turnId === plan.turnId && token.length > 0) {
          this.pendingReply.tokenSent = true;
          this.pendingReply.sentAtMs ??= Date.now();
        }
        this.sendRelay({
          type: "text",
          token,
          last
        });
        const current = this.loadState();
        const next = appendCallerToken(current, plan.turnId, token, last);
        this.stateCache = next;
        this.sendBoard({
          type: "caller_speech",
          turnId: plan.turnId,
          text: accumulated,
          panicLevel: next.panicLevel,
          done: last
        });
        if (last) {
          if (accumulated.trim().length > 0) {
            this.setPendingTurnFullText(accumulated);
          }
          this.saveState(next);
          this.broadcastSnapshot(next);
        }
      }
    });

    if (!abort.signal.aborted) {
      const current = this.loadState();
      const finalized = finalizeCallerTurn(current, plan.turnId);
      if (accumulated.trim().length > 0) {
        this.setPendingTurnFullText(accumulated);
      }
      this.saveState(finalized);
      this.broadcastSnapshot(finalized);
    }

    if (this.activeGenerationAbort === abort) {
      this.activeGenerationAbort = null;
    }
  }

  private handleRelayMessage(raw: string, socketMode: SessionMode): void {
    let msg: ConversationRelayInboundMessage;
    try {
      msg = JSON.parse(raw) as ConversationRelayInboundMessage;
    } catch {
      return;
    }

    if (msg.type === "setup") {
      this.abortActiveGeneration();
      this.pendingReply = null;
      const paramBoard = msg.customParameters?.boardId;
      const paramScenario = msg.customParameters?.scenarioId;
      const paramLease = msg.customParameters?.leaseId;
      const paramOrigin = msg.customParameters?.origin;
      if (paramOrigin) {
        this.setPublicOrigin(paramOrigin);
      }

      const mode: SessionMode = socketMode;

      if (mode !== "sim" && paramLease) {
        this.setActiveLeaseId(paramLease);
      } else if (mode === "sim") {
        this.setActiveLeaseId(null);
      }

      const prev = this.loadState(
        paramBoard || "local-board-session",
        "000000",
        getScenario(paramScenario).id
      );

      const base: SessionSnapshot = {
        ...prev,
        boardId: prev.boardId || paramBoard || "local-board-session",
        scenarioId:
          socketMode === "sim" && paramScenario
            ? getScenario(paramScenario).id
            : prev.scenarioId
      };
      const deferOpening = mode !== "sim";
      const { state, openingMonologue, turnId } = startSession(
        base,
        mode,
        Date.now(),
        { deferOpening }
      );
      if (deferOpening) {
        this.setPendingTurnFullText(null);
        this.setOpeningPendingUntilMs(Date.now() + OPENING_ANSWER_WINDOW_MS);
        this.saveState(state);
        this.broadcastSnapshot(state);
        this.ctx.waitUntil(this.ctx.storage.setAlarm(Date.now() + 1000));
        return;
      }

      this.setOpeningPendingUntilMs(null);
      this.setPendingTurnFullText(openingMonologue);
      this.saveState(state);
      this.broadcastSnapshot(state);
      this.ctx.waitUntil(this.ctx.storage.setAlarm(Date.now() + 1000));

      const abort = new AbortController();
      this.activeGenerationAbort = abort;
      this.ctx.waitUntil(
        this.streamOpeningMonologue(turnId, openingMonologue, mode, abort)
      );
      return;
    }

    if (msg.type === "info") {
      if (msg.name === "clientSpeaking") {
        const speaking = msg.value === "on" || msg.value === true;
        this.dispatcherSpeakingUntilMs =
          Date.now() +
          (speaking ? DISPATCHER_SPEECH_MAX_MS : DISPATCHER_WORDS_WAIT_MS);
      }
      return;
    }

    if (msg.type === "interrupt") {
      if (this.getOpeningPendingUntilMs() !== null) {
        return;
      }
      const nowMs = Date.now();
      this.dispatcherSpeakingUntilMs = Math.max(
        this.dispatcherSpeakingUntilMs,
        nowMs + DISPATCHER_WORDS_WAIT_MS
      );
      const current = this.loadState();
      const durationMs =
        msg.durationUntilInterruptMs ?? msg.durationUntilInterrupt ?? 0;
      const heardNothing =
        durationMs <= UNHEARD_REPLY_MAX_MS &&
        (msg.utteranceUntilInterrupt ?? "").trim() === "";
      const reply = this.pendingReply;
      if (
        heardNothing &&
        reply?.sentAtMs !== undefined &&
        nowMs - reply.sentAtMs > UNHEARD_REPORT_WINDOW_MS
      ) {
        return;
      }
      this.abortActiveGeneration();
      const openingCollision =
        reply?.openingStartedAtMs !== undefined &&
        durationMs <= OPENING_COLLISION_MAX_MS;
      if (reply && (heardNothing || openingCollision)) {
        reply.unheard = true;
        this.setPendingTurnFullText(null);
        const cleared = discardUnheardCallerTurn(
          current,
          reply.turnId,
          Date.now()
        );
        // A line nobody asked for leaves no dispatcher turn to continue.
        if (reply.unprompted) this.pendingReply = null;
        this.saveState(cleared);
        this.broadcastSnapshot(cleared);
        return;
      }
      this.pendingReply = null;
      const plannedFull = this.getPendingTurnFullText() ?? undefined;
      this.setPendingTurnFullText(null);
      const updated = applyInterrupt(
        current,
        msg.utteranceUntilInterrupt ?? "",
        durationMs,
        Date.now(),
        plannedFull
      );
      this.saveState(updated);
      this.broadcastSnapshot(updated);
      return;
    }

    if (msg.type === "dtmf") {
      const current = this.loadState();
      const updated = applyDtmf(current, msg.digit, Date.now());
      this.saveState(updated);
      this.broadcastSnapshot(updated);
      if (updated.dtmfLog.length > current.dtmfLog.length) {
        this.playCue("radio-dispatch.mp3");
      }
      return;
    }

    if (msg.type === "prompt") {
      if (!msg.last) {
        return;
      }
      this.dispatcherSpeakingUntilMs = 0;
      if (this.getOpeningPendingUntilMs() !== null) {
        this.setOpeningPendingUntilMs(null);
        const nowMs = Date.now();
        const current = this.loadState();
        const answered = sanitizeDispatcherPrompt(msg.voicePrompt);
        if (answered.length > 0) {
          current.transcript.push({
            id: `disp-${current.transcript.length + 1}`,
            speaker: "dispatcher",
            text: answered,
            timestampMs: Math.max(0, nowMs - (current.startedAtMs ?? nowMs)),
            interrupted: false
          });
        }
        this.startOpeningMonologue(current, nowMs);
        return;
      }
      const promptReceivedAtMs = Date.now();
      const cleanedPrompt = sanitizeDispatcherPrompt(msg.voicePrompt);
      if (isNoisePrompt(cleanedPrompt)) {
        const activeSnap = this.loadState();
        if (activeSnap.status === "ACTIVE") {
          activeSnap.lastActivityAtMs = promptReceivedAtMs;
          this.saveState(activeSnap);
        }
        return;
      }
      if (this.continueGreeting(cleanedPrompt, promptReceivedAtMs)) {
        return;
      }
      this.abortActiveGeneration();
      this.setPendingTurnFullText(null);
      const current = this.loadState();
      if (current.llmTurnCount >= MAX_LLM_TURNS_PER_SESSION) {
        this.sendRelay({
          type: "text",
          token:
            "Dispatch shift turn cap reached. Please press 1, 2, or 3 to route units or wrap up.",
          last: true
        });
        return;
      }

      const prior = this.pendingReply;
      const continuesTurn =
        prior !== null && (prior.unheard || !prior.tokenSent);
      const { state, plan } = applyDispatcherPrompt(
        current,
        cleanedPrompt,
        promptReceivedAtMs,
        continuesTurn ? { requiredPhrases: prior.requiredPhrases } : undefined
      );
      this.pendingReply = plan
        ? {
            turnId: plan.turnId,
            requiredPhrases: plan.requiredPhrases,
            tokenSent: false,
            unheard: false
          }
        : null;
      this.saveState(state);
      this.broadcastSnapshot(state);

      if (plan) {
        const dispatcherTurn =
          state.transcript.findLast((t) => t.speaker === "dispatcher")?.text ??
          cleanedPrompt;
        const abort = new AbortController();
        this.activeGenerationAbort = abort;
        this.ctx.waitUntil(
          this.streamPlanTurn(
            plan,
            state.mode,
            abort,
            promptReceivedAtMs,
            dispatcherTurn
          )
        );
      }
      return;
    }

    if (msg.type === "error") {
      this.sendBoard({
        type: "error",
        message:
          msg.description || "ConversationRelay reported a transport error."
      });
    }
  }

  private handleBoardMessage(ws: WebSocket, raw: string): void {
    let msg: BoardInboundMessage;
    try {
      msg = JSON.parse(raw) as BoardInboundMessage;
    } catch {
      return;
    }

    const current = this.loadState();
    if (msg.type === "sync") {
      if (current.linkCode && current.linkCode !== "000000") {
        this.ctx.waitUntil(
          this.env.BUDGET_GUARD_DO.getByName(
            "global-budget-guard"
          ).refreshBoardLink(
            current.linkCode,
            current.boardId,
            current.scenarioId
          )
        );
      }
      ws.send(
        JSON.stringify({
          type: "snapshot",
          snapshot: { ...current, serverNowMs: Date.now() }
        } satisfies BoardOutboundMessage)
      );
      return;
    }

    if (msg.type === "select_scenario") {
      if (current.status === "ACTIVE") {
        return;
      }
      const next = createInitialState(
        current.boardId,
        current.linkCode,
        getScenario(msg.scenarioId).id,
        current.mode,
        Date.now()
      );
      this.saveState(next);
      this.broadcastSnapshot(next);
      this.ctx.waitUntil(
        this.scheduleRetentionPurge()
      );
      return;
    }

    if (msg.type === "reset") {
      this.abortActiveGeneration();
      if (current.status === "ACTIVE") {
        const done = completeSession(current, "MANUAL_END", Date.now());
        this.sendRelay({
          type: "end",
          handoffData: JSON.stringify({
            reason: "RESET",
            score: done.debrief?.totalScore ?? 0
          })
        });
        this.closeAllRelaySockets(1000, "Board reset");
        this.ctx.waitUntil(this.releaseLiveLease(done.elapsedMs));
      }
      const nextScenario = msg.scenarioId
        ? getScenario(msg.scenarioId).id
        : current.scenarioId;
      const next = createInitialState(
        current.boardId,
        current.linkCode,
        nextScenario,
        "sim",
        Date.now()
      );
      this.saveState(next);
      this.broadcastSnapshot(next);
      this.ctx.waitUntil(
        this.scheduleRetentionPurge()
      );
      return;
    }

    if (msg.type === "end_call") {
      if (current.status !== "ACTIVE") {
        return;
      }
      this.abortActiveGeneration();
      this.setOpeningPendingUntilMs(null);
      const done = completeSession(current, "MANUAL_END", Date.now());
      this.saveState(done);
      this.broadcastSnapshot(done);
      this.sendRelay({
        type: "end",
        handoffData: this.buildHandoffData(done, "MANUAL_END")
      });
      this.ctx.waitUntil(this.releaseLiveLease(done.elapsedMs));
      this.ctx.waitUntil(this.scheduleRetentionPurge());
    }
  }

  async webSocketMessage(
    ws: WebSocket,
    message: string | ArrayBuffer
  ): Promise<void> {
    if (typeof message !== "string") {
      return;
    }
    if (message.length > 16_384) {
      try {
        ws.close(1009, "Message too large");
      } catch {
        // Ignore already closed socket
      }
      return;
    }
    const tags = this.ctx.getTags(ws);
    if (tags.includes("relay")) {
      const relays = this.ctx.getWebSockets("relay");
      const latestRelay = relays[relays.length - 1];
      if (latestRelay && ws !== latestRelay) {
        return;
      }
      const modeTag = tags.find((t) => t.startsWith("mode:"));
      const socketMode = (modeTag ? modeTag.slice(5) : "sim") as SessionMode;
      this.handleRelayMessage(message, socketMode);
    } else if (tags.includes("board")) {
      this.handleBoardMessage(ws, message);
    }
  }

  async webSocketClose(
    ws: WebSocket,
    code: number,
    reason: string
  ): Promise<void> {
    const tags = this.ctx.getTags(ws);
    if (tags.includes("relay")) {
      const remainingRelays = this.ctx
        .getWebSockets("relay")
        .filter((s) => s !== ws);
      if (remainingRelays.length === 0) {
        const current = this.loadState();
        if (current.status === "ACTIVE") {
          this.abortActiveGeneration();
          const done = completeSession(current, "MANUAL_END", Date.now());
          this.saveState(done);
          this.broadcastSnapshot(done);
          await this.releaseLiveLease(done.elapsedMs);
          await this.scheduleRetentionPurge();
        } else {
          await this.releaseLiveLease(current.elapsedMs);
        }
      }
    }
    try {
      ws.close(code, reason);
    } catch {
      // Ignore already closed socket
    }
  }

  async alarm(): Promise<void> {
    const current = this.loadState();

    if (current.status === "IDLE") {
      const nowMs = Date.now();
      const lastActivityMs = current.lastActivityAtMs ?? nowMs;
      if (nowMs - lastActivityMs >= RETENTION_PURGE_MS - 60_000) {
        await this.purgeExpiredSession();
        return;
      }
      await this.ctx.storage.setAlarm(lastActivityMs + RETENTION_PURGE_MS);
      return;
    }

    if (current.status === "COMPLETED" && current.pendingEndAtMs === null) {
      // The last call tick can still fire here right after a hang-up.
      const purgeAtMs = Number(this.getMeta("purgeAtMs"));
      if (!purgeAtMs) {
        await this.scheduleRetentionPurge();
      } else if (Date.now() < purgeAtMs) {
        await this.ctx.storage.setAlarm(purgeAtMs);
      } else {
        await this.purgeExpiredSession();
      }
      return;
    }

    const openingUntilMs = this.getOpeningPendingUntilMs();
    if (current.status === "ACTIVE" && openingUntilMs !== null) {
      const nowMs = Date.now();
      if (nowMs >= openingUntilMs) {
        this.setOpeningPendingUntilMs(null);
        this.startOpeningMonologue(current, nowMs);
      }
      await this.ctx.storage.setAlarm(Date.now() + 1000);
      return;
    }

    const outcome = applyTick(
      current,
      Date.now(),
      this.isDispatcherSpeaking()
    );
    if (outcome.changed) {
      this.saveState(outcome.state);
      this.broadcastSnapshot(outcome.state);
    }

    const cue = outcome.playSfx === "siren" ? SIREN_CUE : this.pendingCue;
    if (outcome.completed) {
      // Last chance for the siren: it leads into the closing line.
      const lineQuiet =
        !this.isDispatcherSpeaking() &&
        current.activeCallerTurnId === null &&
        Date.now() >= (current.speakingUntilMs ?? 0);
      if (cue === SIREN_CUE && lineQuiet) {
        this.sendCue(cue, true);
      }
      this.pendingCue = null;
    } else if (cue) {
      this.playCue(cue);
    }

    if (outcome.unpromptedSpeech) {
      this.abortActiveGeneration();
      this.pendingReply = {
        turnId: outcome.unpromptedSpeech.turnId,
        requiredPhrases: [],
        tokenSent: true,
        unheard: false,
        sentAtMs: Date.now(),
        unprompted: true
      };
      const spoken = normalizeForSpeech(outcome.unpromptedSpeech.text);
      this.setPendingTurnFullText(spoken);
      this.sendRelay({
        type: "text",
        token: spoken,
        last: true,
        ...(outcome.completed ? { interruptible: false } : {})
      });
      this.sendBoard({
        type: "caller_speech",
        turnId: outcome.unpromptedSpeech.turnId,
        text: spoken,
        panicLevel: outcome.state.panicLevel,
        done: true
      });
    }

    if (outcome.shouldSendEnd) {
      this.abortActiveGeneration();
      this.sendRelay({
        type: "end",
        handoffData: this.buildHandoffData(
          outcome.state,
          outcome.state.completionReason ?? "UNITS_ON_SCENE"
        )
      });
      await this.releaseLiveLease(outcome.state.elapsedMs);
      await this.scheduleRetentionPurge();
      return;
    }

    if (outcome.state.status === "ACTIVE" || outcome.state.pendingEndAtMs !== null) {
      await this.ctx.storage.setAlarm(Date.now() + 1000);
    } else {
      await this.ctx.storage.deleteAlarm();
    }
  }
}
