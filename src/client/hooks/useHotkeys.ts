import { useEffect, useRef } from "react";
import type { SessionStatus } from "../../shared/protocol";
import type { ChannelCaps } from "../state/derive";

interface UseHotkeysOptions {
  phase: SessionStatus;
  caps: ChannelCaps;
  callerSpeaking: boolean;
  onAnswerIdle: () => void;
  onStartPtt: () => void;
  onStopPtt: () => void;
  onManualBargeIn: () => void;
  onDispatchDigit: (digit: string) => void;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

export function useHotkeys(options: UseHotkeysOptions): void {
  const spaceHeldRef = useRef(false);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      const opts = optionsRef.current;

      if (e.key === "Escape") {
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableElement(document.activeElement) || isEditableElement(e.target)) {
        return;
      }

      if (e.code === "Space" || e.key === " ") {
        if (opts.phase === "IDLE" || opts.phase === "ACTIVE") {
          e.preventDefault();
        }
        if (e.repeat) return;

        if (opts.phase === "IDLE") {
          opts.onAnswerIdle();
          return;
        }

        if (opts.phase === "ACTIVE") {
          spaceHeldRef.current = true;
          if (opts.caps.pushToTalk) {
            opts.onStartPtt();
          } else if (opts.caps.manualCutIn) {
            opts.onManualBargeIn();
          }
        }
        return;
      }

      if (e.repeat) return;

      if (
        opts.phase === "ACTIVE" &&
        opts.caps.boardDtmf &&
        (e.key === "1" || e.key === "2" || e.key === "3" || e.key === "9")
      ) {
        e.preventDefault();
        opts.onDispatchDigit(e.key);
      }
    }

    function handleKeyUp(e: KeyboardEvent) {
      if (e.code !== "Space" && e.key !== " ") return;
      if (isEditableElement(document.activeElement) || isEditableElement(e.target)) {
        return;
      }
      const opts = optionsRef.current;
      if (opts.phase === "IDLE" || opts.phase === "ACTIVE") {
        e.preventDefault();
      }
      if (!spaceHeldRef.current) return;
      spaceHeldRef.current = false;
      if (opts.phase === "ACTIVE" && opts.caps.pushToTalk) {
        opts.onStopPtt();
      }
    }

    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("keyup", handleKeyUp, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("keyup", handleKeyUp, true);
    };
  }, []);
}
