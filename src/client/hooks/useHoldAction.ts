import { useCallback, useEffect, useRef, useState } from "react";

export function useHoldAction(
  enabled: boolean,
  durationMs: number,
  onConfirm: () => void
) {
  const [progress, setProgress] = useState(0);
  const [holding, setHolding] = useState(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const startRef = useRef<number>(0);
  const confirmedRef = useRef(false);
  const onConfirmRef = useRef(onConfirm);
  onConfirmRef.current = onConfirm;

  const cancel = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    confirmedRef.current = false;
    setHolding(false);
    setProgress(0);
  }, []);

  useEffect(() => {
    if (!enabled) {
      cancel();
    }
  }, [enabled, cancel]);

  useEffect(() => cancel, [cancel]);

  const startHold = useCallback(() => {
    if (!enabled) return;
    cancel();
    confirmedRef.current = false;
    startRef.current = performance.now();
    setHolding(true);

    timerRef.current = setInterval(() => {
      const elapsed = performance.now() - startRef.current;
      const pct = Math.min(1, elapsed / durationMs);
      setProgress(pct);
      if (pct >= 1 && !confirmedRef.current) {
        confirmedRef.current = true;
        cancel();
        onConfirmRef.current();
      }
    }, 30);
  }, [enabled, durationMs, cancel]);

  return {
    holding,
    progress,
    bind: {
      onPointerDown: startHold,
      onPointerUp: cancel,
      onPointerLeave: cancel,
      onPointerCancel: cancel,
      onBlur: cancel
    }
  };
}
