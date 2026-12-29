import { useCallback, useEffect, useRef, useState } from "react";
import type {
  BoardInboundMessage,
  BoardOutboundMessage,
  ConfigStatusResponse,
  ScenarioId,
  SessionSnapshot
} from "../../shared/protocol";

export type BoardLinkState =
  | "connecting"
  | "linked"
  | "reconnecting"
  | "offline";

const STORAGE_BOARD_ID_KEY = "htl_board_id_v1";
const PING_INTERVAL_MS = 25_000;
const BASE_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 8_000;

function readStoredBoardId(): string | null {
  try {
    const val = sessionStorage.getItem(STORAGE_BOARD_ID_KEY);
    return val && val.length >= 16 ? val : null;
  } catch {
    return null;
  }
}

function writeStoredBoardId(boardId: string): void {
  try {
    sessionStorage.setItem(STORAGE_BOARD_ID_KEY, boardId);
  } catch {
    // Ignore storage unavailability
  }
}

function clearStoredBoardId(): void {
  try {
    sessionStorage.removeItem(STORAGE_BOARD_ID_KEY);
  } catch {
    // Ignore storage unavailability
  }
}

export interface UseBoardSocketResult {
  config: ConfigStatusResponse | null;
  snapshot: SessionSnapshot;
  linkState: BoardLinkState;
  liveCallerTurn: { turnId: string; text: string } | null;
  boardError: string | null;
  clearBoardError: () => void;
  sendCommand: (msg: BoardInboundMessage) => void;
  clearLiveCallerTurn: () => void;
}

export function useBoardSocket(
  initialFallback: SessionSnapshot,
  onPanicUpdate?: (panicLevel: number) => void
): UseBoardSocketResult {
  const [config, setConfig] = useState<ConfigStatusResponse | null>(null);
  const [snapshot, setSnapshot] = useState<SessionSnapshot>(initialFallback);
  const [linkState, setLinkState] = useState<BoardLinkState>("connecting");
  const [liveCallerTurn, setLiveCallerTurn] = useState<{
    turnId: string;
    text: string;
  } | null>(null);
  const [boardError, setBoardError] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const backoffRef = useRef<number>(BASE_BACKOFF_MS);
  const disposedRef = useRef(false);
  const everLinkedRef = useRef(false);
  const staleResetTriedRef = useRef(false);
  const consecutiveFailuresRef = useRef(0);
  const boardIdRef = useRef<string | null>(readStoredBoardId());
  const scenarioIdRef = useRef<ScenarioId>(initialFallback.scenarioId);
  scenarioIdRef.current = snapshot.scenarioId;
  const onPanicRef = useRef(onPanicUpdate);
  onPanicRef.current = onPanicUpdate;

  const clearTimers = useCallback(() => {
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (pingTimerRef.current) {
      clearInterval(pingTimerRef.current);
      pingTimerRef.current = null;
    }
  }, []);

  const createFreshSession = useCallback(async (scenarioId: ScenarioId = "grease-fire-oak") => {
    const res = await fetch("/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenarioId, mode: "sim" })
    });
    if (!res.ok) {
      throw new Error("Failed to create dispatch session.");
    }
    const data = (await res.json()) as { snapshot: SessionSnapshot };
    everLinkedRef.current = false;
    consecutiveFailuresRef.current = 0;
    writeStoredBoardId(data.snapshot.boardId);
    boardIdRef.current = data.snapshot.boardId;
    setSnapshot(data.snapshot);
    onPanicRef.current?.(data.snapshot.panicLevel);
    return data.snapshot.boardId;
  }, []);

  const openSocket = useCallback(
    (boardId: string, isReconnect: boolean) => {
      if (disposedRef.current) return;
      clearTimers();
      if (wsRef.current) {
        try {
          wsRef.current.close();
        } catch {
          // Ignore closing old socket
        }
        wsRef.current = null;
      }

      setLinkState(isReconnect ? "reconnecting" : "connecting");
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(
        `${protocol}//${window.location.host}/ws/board?boardId=${encodeURIComponent(
          boardId
        )}`
      );
      wsRef.current = ws;

      ws.onopen = () => {
        if (disposedRef.current || wsRef.current !== ws) return;
        everLinkedRef.current = true;
        staleResetTriedRef.current = false;
        consecutiveFailuresRef.current = 0;
        backoffRef.current = BASE_BACKOFF_MS;
        setLinkState("linked");
        setBoardError(null);
        if (isReconnect) {
          ws.send(JSON.stringify({ type: "sync" } satisfies BoardInboundMessage));
        }
        pingTimerRef.current = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send("ping");
          }
        }, PING_INTERVAL_MS);
      };

      ws.onmessage = (event) => {
        if (typeof event.data !== "string" || event.data === "pong") return;
        let msg: BoardOutboundMessage;
        try {
          msg = JSON.parse(event.data) as BoardOutboundMessage;
        } catch {
          return;
        }

        if (msg.type === "snapshot") {
          if (msg.snapshot.linkCode === "000000") {
            staleResetTriedRef.current = true;
            wsRef.current = null;
            try {
              ws.close();
            } catch {
              // Ignore closing socket on stale session reset
            }
            clearStoredBoardId();
            boardIdRef.current = null;
            void createFreshSession(msg.snapshot.scenarioId)
              .then((freshId) => {
                if (!disposedRef.current) openSocket(freshId, false);
              })
              .catch(() => {
                if (!disposedRef.current) {
                  setLinkState("offline");
                  setBoardError("Unable to reach dispatch worker backend.");
                }
              });
            return;
          }
          setSnapshot(msg.snapshot);
          onPanicRef.current?.(msg.snapshot.panicLevel);
          if (msg.snapshot.status !== "ACTIVE") {
            setLiveCallerTurn(null);
          }
        } else if (msg.type === "caller_speech") {
          onPanicRef.current?.(msg.panicLevel);
          setLiveCallerTurn(
            msg.done ? null : { turnId: msg.turnId, text: msg.text }
          );
        } else if (msg.type === "error") {
          setBoardError(msg.message);
        }
      };

      ws.onclose = (event) => {
        if (disposedRef.current || wsRef.current !== ws) return;
        clearTimers();
        consecutiveFailuresRef.current += 1;
        const shouldRecoverStale =
          event.code === 4404 ||
          ((!everLinkedRef.current || consecutiveFailuresRef.current >= 3) &&
            !staleResetTriedRef.current);
        if (shouldRecoverStale) {
          staleResetTriedRef.current = true;
          clearStoredBoardId();
          boardIdRef.current = null;
          setLinkState("connecting");
          void createFreshSession(scenarioIdRef.current)
            .then((freshId) => {
              if (!disposedRef.current) {
                openSocket(freshId, false);
              }
            })
            .catch(() => {
              if (!disposedRef.current) {
                setLinkState("offline");
                setBoardError("Unable to reach dispatch worker backend.");
              }
            });
          return;
        }
        setLinkState("reconnecting");
        const delay = backoffRef.current;
        backoffRef.current = Math.min(MAX_BACKOFF_MS, backoffRef.current * 2);
        reconnectTimerRef.current = setTimeout(() => {
          const id = boardIdRef.current;
          if (id) {
            openSocket(id, true);
          }
        }, delay);
      };
    },
    [clearTimers, createFreshSession]
  );

  useEffect(() => {
    disposedRef.current = false;

    async function bootstrap() {
      try {
        const cfgRes = await fetch("/api/config/status");
        if (!disposedRef.current && cfgRes.ok) {
          setConfig((await cfgRes.json()) as ConfigStatusResponse);
        }
        const existingId = boardIdRef.current;
        const boardId = existingId ?? (await createFreshSession());
        if (!disposedRef.current) {
          openSocket(boardId, false);
        }
      } catch {
        if (!disposedRef.current) {
          setLinkState("offline");
          setBoardError("Unable to reach dispatch worker backend.");
        }
      }
    }

    void bootstrap();

    return () => {
      disposedRef.current = true;
      clearTimers();
      if (wsRef.current) {
        try {
          wsRef.current.close();
        } catch {
          // Ignore cleanup close error
        }
        wsRef.current = null;
      }
    };
  }, [clearTimers, createFreshSession, openSocket]);

  const sendCommand = useCallback((msg: BoardInboundMessage) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
      // Answering right after a choice must not start the previous emergency.
      if (msg.type === "select_scenario") {
        setSnapshot((prev) => ({ ...prev, scenarioId: msg.scenarioId }));
      }
    }
  }, []);

  const clearBoardError = useCallback(() => setBoardError(null), []);
  const clearLiveCallerTurn = useCallback(() => setLiveCallerTurn(null), []);

  return {
    config,
    snapshot,
    linkState,
    liveCallerTurn,
    boardError,
    clearBoardError,
    sendCommand,
    clearLiveCallerTurn
  };
}
