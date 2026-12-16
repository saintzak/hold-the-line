import { useEffect, useRef, useState } from "react";
import type { SessionSnapshot } from "../../shared/protocol";
import {
  deriveClock,
  type ClockAnchor,
  type ClockView
} from "../state/derive";

export function useCallClock(snapshot: SessionSnapshot): ClockView {
  const anchorRef = useRef<ClockAnchor | null>(null);
  const [clock, setClock] = useState<ClockView>(() =>
    deriveClock(snapshot, performance.now(), null)
  );

  useEffect(() => {
    const nowPerf = performance.now();
    const prev = anchorRef.current;
    const sameCall = prev && prev.startedAtMs === snapshot.startedAtMs;
    const initial = deriveClock(snapshot, nowPerf, prev);

    anchorRef.current = {
      startedAtMs: snapshot.startedAtMs,
      snapshotElapsedMs: snapshot.elapsedMs,
      serverNowMs: snapshot.serverNowMs ?? null,
      capturedPerfMs: nowPerf,
      lastDisplayMs: sameCall
        ? Math.max(prev.lastDisplayMs, initial.displayElapsedMs)
        : initial.displayElapsedMs
    };
    setClock(initial);

    if (snapshot.status !== "ACTIVE") {
      return;
    }

    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const intervalMs = reducedMotion ? 1000 : 180;

    const timer = setInterval(() => {
      const nextNow = performance.now();
      const next = deriveClock(snapshot, nextNow, anchorRef.current);
      if (anchorRef.current) {
        anchorRef.current.lastDisplayMs = next.displayElapsedMs;
      }
      setClock(next);
    }, intervalMs);

    return () => clearInterval(timer);
  }, [
    snapshot.status,
    snapshot.startedAtMs,
    snapshot.elapsedMs,
    snapshot.serverNowMs,
    snapshot.speakingUntilMs
  ]);

  return clock;
}
