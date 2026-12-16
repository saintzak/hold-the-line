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
import {
  normalizeForSpeech,
  streamCallerReply,
  streamTextChunks
} from "./llm-gateway";
import {
  appendCallerToken,
  applyDispatcherPrompt,
  applyDtmf,
  applyInterrupt,
  applyTick,
  completeSession,
  createInitialState,
  finalizeCallerTurn,
  startSession,
  type CallerTurnPlan
} from "./scenario-engine";
import { getScenario } from "./scenarios";

export class CallSessionDO extends DurableObject<AppEnv> {
  private activeGenerationAbort: AbortController | null = null;
  private stateCache: SessionSnapshot | null = null;

  constructor(ctx: DurableObjectState, env: AppEnv) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS session_state (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          json TEXT NOT NULL
        );
      `);
    });
  }

  private loadState(
    fallbackCode = "LOCAL",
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
      fallbackCode,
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

  private abortActiveGeneration(): void {
    if (this.activeGenerationAbort) {
      this.activeGenerationAbort.abort();
      this.activeGenerationAbort = null;
    }
  }

  async initSession(
    sessionCode: string,
    scenarioId?: ScenarioId,
    mode: SessionMode = "sim"
  ): Promise<SessionSnapshot> {
    this.abortActiveGeneration();
    await this.ctx.storage.deleteAlarm();
    const existingRow = this.ctx.storage.sql
      .exec<{ json: string }>("SELECT json FROM session_state WHERE id = 1")
      .toArray()[0];
    const existingScenario = existingRow
      ? (JSON.parse(existingRow.json) as SessionSnapshot).scenarioId
      : undefined;
    const scenario = getScenario(scenarioId ?? existingScenario);
    const created = createInitialState(
      sessionCode,
      scenario.id,
      mode,
      Date.now()
    );
    this.saveState(created);
    this.broadcastSnapshot(created);
    return created;
  }

  async getSnapshot(sessionCode: string): Promise<SessionSnapshot> {
    return this.loadState(sessionCode);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const sessionCode = url.searchParams.get("sessionCode") || "LOCAL";
    const scenarioParam = url.searchParams.get("scenarioId") || undefined;
    const scenarioId = getScenario(scenarioParam).id;
    const modeParam = (url.searchParams.get("mode") || "sim") as SessionMode;

    if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const role = url.pathname.endsWith("/relay") ? "relay" : "board";
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
      this.ctx.acceptWebSocket(server, [role]);

      const existing = this.loadState(sessionCode, scenarioId);
      if (role === "board") {
        server.send(
          JSON.stringify({
            type: "snapshot",
            snapshot: existing
          } satisfies BoardOutboundMessage)
        );
      } else if (existing.status === "IDLE") {
        const updated: SessionSnapshot = { ...existing, mode: modeParam };
        this.saveState(updated);
      }

      return new Response(null, { status: 101, webSocket: client });
    }

    if (request.method === "POST" && url.pathname.endsWith("/init")) {
      const body = (await request.json().catch(() => ({}))) as {
        scenarioId?: ScenarioId;
        mode?: SessionMode;
      };
      const snapshot = await this.initSession(
        sessionCode,
        body.scenarioId,
        body.mode ?? modeParam
      );
      return Response.json({ snapshot });
    }

    const snapshot = await this.getSnapshot(sessionCode);
    return Response.json({ snapshot });
  }

  private async streamOpeningMonologue(
    turnId: string,
    monologue: string,
    mode: SessionMode,
    abort: AbortController
  ): Promise<void> {
    const delayMs = mode === "sim" ? 20 : 0;
    let accumulated = "";
    await streamTextChunks(monologue, abort.signal, delayMs, (token, last) => {
      if (abort.signal.aborted) return;
      accumulated += token;
      this.sendRelay({
        type: "text",
        token,
        last,
        interruptible: true
      });
      const current = this.loadState();
      const next = appendCallerToken(current, turnId, token, last);
      this.saveState(next);
      this.sendBoard({
        type: "caller_speech",
        turnId,
        text: accumulated,
        panicLevel: next.panicLevel,
        done: last
      });
      if (last) {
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
    abort: AbortController
  ): Promise<void> {
    const delayMs = mode === "sim" ? 22 : 0;
    let accumulated = "";

    await streamCallerReply({
      plan,
      env: this.env,
      signal: abort.signal,
      chunkDelayMs: delayMs,
      onToken: (token, last) => {
        if (abort.signal.aborted) return;
        accumulated += token;
        this.sendRelay({
          type: "text",
          token,
          last,
          interruptible: true
        });
        const current = this.loadState();
        const next = appendCallerToken(current, plan.turnId, token, last);
        this.saveState(next);
        this.sendBoard({
          type: "caller_speech",
          turnId: plan.turnId,
          text: accumulated,
          panicLevel: next.panicLevel,
          done: last
        });
        if (last) {
          this.broadcastSnapshot(next);
        }
      }
    });

    if (!abort.signal.aborted) {
      const current = this.loadState();
      const finalized = finalizeCallerTurn(current, plan.turnId);
      this.saveState(finalized);
      this.broadcastSnapshot(finalized);
    }

    if (this.activeGenerationAbort === abort) {
      this.activeGenerationAbort = null;
    }
  }

  private handleRelayMessage(raw: string): void {
    let msg: ConversationRelayInboundMessage;
    try {
      msg = JSON.parse(raw) as ConversationRelayInboundMessage;
    } catch {
      return;
    }

    if (msg.type === "setup") {
      this.abortActiveGeneration();
      const paramCode = msg.customParameters?.sessionCode;
      const paramScenario = msg.customParameters?.scenarioId;
      const paramMode = msg.customParameters?.mode as SessionMode | undefined;
      const prev = this.loadState(paramCode || "LOCAL", getScenario(paramScenario).id);

      const base: SessionSnapshot = {
        ...prev,
        sessionCode: paramCode || prev.sessionCode,
        scenarioId: paramScenario ? getScenario(paramScenario).id : prev.scenarioId
      };
      const mode: SessionMode = paramMode ?? prev.mode ?? "sim";
      const { state, openingMonologue, turnId } = startSession(
        base,
        mode,
        Date.now()
      );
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

    if (msg.type === "interrupt") {
      this.abortActiveGeneration();
      const current = this.loadState();
      const durationMs =
        msg.durationUntilInterruptMs ?? msg.durationUntilInterrupt ?? 0;
      const updated = applyInterrupt(
        current,
        msg.utteranceUntilInterrupt ?? "",
        durationMs,
        Date.now()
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
      return;
    }

    if (msg.type === "prompt") {
      if (!msg.last) {
        return;
      }
      this.abortActiveGeneration();
      const current = this.loadState();
      const { state, plan } = applyDispatcherPrompt(
        current,
        msg.voicePrompt,
        Date.now()
      );
      this.saveState(state);
      this.broadcastSnapshot(state);

      if (plan) {
        const abort = new AbortController();
        this.activeGenerationAbort = abort;
        this.ctx.waitUntil(this.streamPlanTurn(plan, state.mode, abort));
      }
      return;
    }

    if (msg.type === "error") {
      this.sendBoard({
        type: "error",
        message: msg.description || "ConversationRelay reported a transport error."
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
      ws.send(
        JSON.stringify({
          type: "snapshot",
          snapshot: current
        } satisfies BoardOutboundMessage)
      );
      return;
    }

    if (msg.type === "select_scenario") {
      if (current.status === "ACTIVE") {
        return;
      }
      const next = createInitialState(
        current.sessionCode,
        getScenario(msg.scenarioId).id,
        current.mode,
        Date.now()
      );
      this.saveState(next);
      this.broadcastSnapshot(next);
      return;
    }

    if (msg.type === "reset") {
      this.abortActiveGeneration();
      this.ctx.waitUntil(this.ctx.storage.deleteAlarm());
      const nextScenario = msg.scenarioId
        ? getScenario(msg.scenarioId).id
        : current.scenarioId;
      const next = createInitialState(
        current.sessionCode,
        nextScenario,
        current.mode,
        Date.now()
      );
      this.saveState(next);
      this.broadcastSnapshot(next);
      return;
    }

    if (msg.type === "end_call") {
      if (current.status !== "ACTIVE") {
        return;
      }
      this.abortActiveGeneration();
      this.ctx.waitUntil(this.ctx.storage.deleteAlarm());
      const done = completeSession(current, "MANUAL_END", Date.now());
      this.saveState(done);
      this.broadcastSnapshot(done);
      this.sendRelay({
        type: "end",
        handoffData: JSON.stringify({
          reason: "MANUAL_END",
          score: done.debrief?.totalScore ?? 0
        })
      });
    }
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") {
      return;
    }
    const tags = this.ctx.getTags(ws);
    if (tags.includes("relay")) {
      this.handleRelayMessage(message);
    } else if (tags.includes("board")) {
      this.handleBoardMessage(ws, message);
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    const tags = this.ctx.getTags(ws);
    if (tags.includes("relay")) {
      const current = this.loadState();
      if (current.status === "ACTIVE") {
        this.abortActiveGeneration();
        await this.ctx.storage.deleteAlarm();
        const done = completeSession(current, "MANUAL_END", Date.now());
        this.saveState(done);
        this.broadcastSnapshot(done);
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
    if (current.status !== "ACTIVE") {
      await this.ctx.storage.deleteAlarm();
      return;
    }

    const outcome = applyTick(current, Date.now());
    if (outcome.changed) {
      this.saveState(outcome.state);
      this.broadcastSnapshot(outcome.state);
    }

    if (outcome.unpromptedSpeech) {
      const spoken = normalizeForSpeech(outcome.unpromptedSpeech.text);
      this.sendRelay({
        type: "text",
        token: spoken,
        last: true,
        interruptible: !outcome.completed
      });
      this.sendBoard({
        type: "caller_speech",
        turnId: outcome.unpromptedSpeech.turnId,
        text: spoken,
        panicLevel: outcome.state.panicLevel,
        done: true
      });
    }

    if (outcome.completed) {
      this.abortActiveGeneration();
      this.sendRelay({
        type: "end",
        handoffData: JSON.stringify({
          reason: outcome.state.completionReason,
          score: outcome.state.debrief?.totalScore ?? 0,
          grade: outcome.state.debrief?.grade ?? "C"
        })
      });
      await this.ctx.storage.deleteAlarm();
      return;
    }

    await this.ctx.storage.setAlarm(Date.now() + 1000);
  }
}
