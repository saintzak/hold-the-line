import { useEffect, useRef } from "react";
import type { UnitKind } from "../../shared/protocol";
import type { LogRowView } from "../state/derive";

interface VoiceLogProps {
  rows: LogRowView[];
  callerSpeaking: boolean;
}

const KEY_PIP_BG: Record<UnitKind | "ALL", string> = {
  FIRE: "bg-fire",
  EMS: "bg-ems",
  PATROL: "bg-patrol",
  ALL: "bg-ink-1"
};

export function VoiceLog({ rows, callerSpeaking }: VoiceLogProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);

  const finalizedCount = rows.filter(
    (r) => r.kind === "dtmf" || !r.streaming
  ).length;
  const lastRowText =
    rows[rows.length - 1]?.kind === "turn"
      ? (rows[rows.length - 1] as { text: string }).text
      : "";

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !stickToBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [rows.length, finalizedCount, lastRowText]);

  function handleScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromBottom =
      el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = distanceFromBottom <= 48;
  }

  return (
    <div
      ref={scrollRef}
      onScroll={handleScroll}
      aria-label="Time-coded continuous voice log"
      className="flex min-h-[240px] max-h-[380px] flex-1 flex-col gap-2.5 overflow-y-auto px-4 py-3 lg:min-h-0 lg:max-h-none lg:px-5"
    >
      {rows.length === 0 ? (
        <div className="my-auto text-center text-sm text-ink-3">
          {callerSpeaking
            ? "Connecting audio relay..."
            : "Waiting for incoming voice frames..."}
        </div>
      ) : (
        rows.map((row) => {
          if (row.kind === "dtmf") {
            return (
              <div
                key={row.id}
                data-row="dtmf"
                className="flex items-baseline gap-3 py-0.5 text-[13px] leading-5"
              >
                <span className="w-11 shrink-0 font-mono text-xs text-ink-3 tabular-nums">
                  {row.timeLabel}
                </span>
                <span className="inline-flex w-14 shrink-0 items-center gap-1.5 font-mono text-xs font-semibold text-ink-2">
                  <span
                    aria-hidden="true"
                    className={`inline-block h-2 w-2 rounded-[1px] ${KEY_PIP_BG[row.unitKind]}`}
                  />
                  <span>{row.digit}</span>
                </span>
                <span className="min-w-0 max-w-[72ch] truncate font-mono text-xs text-ink-3">
                  {row.note}
                </span>
              </div>
            );
          }

          const isCaller = row.speaker === "caller";
          return (
            <div
              key={row.id}
              data-row={isCaller ? "caller" : "dispatcher"}
              aria-live={row.streaming ? "off" : "polite"}
              className="flex flex-col gap-0.5 py-0.5"
            >
              <div className="flex items-start gap-3">
                <span className="mt-0.5 w-11 shrink-0 font-mono text-xs text-ink-3 tabular-nums">
                  {row.timeLabel}
                </span>
                <span
                  className={`mt-0.5 w-14 shrink-0 font-mono text-xs font-semibold ${
                    isCaller ? "text-ink-2" : "text-ink-1"
                  }`}
                >
                  {row.roleTag}
                </span>
                <p className="min-w-0 max-w-[72ch] flex-1 text-[15px] leading-[22px] text-ink-1">
                  <span>{row.text || "..."}</span>
                  {row.splice && (
                    <>
                      <span
                        aria-hidden="true"
                        className="ml-1 inline-block h-[19px] w-[3px] align-text-bottom bg-voice"
                      />
                      <span
                        data-mark="cut"
                        className="ml-2 inline-block align-baseline font-mono text-xs font-semibold text-voice"
                      >
                        {row.splice.cutOffsetLabel}
                      </span>
                    </>
                  )}
                </p>
              </div>

              {/* Explicit UNSAID tag in role column for unvoiced caller remainder */}
              {row.splice?.unspokenText && (
                <div className="flex items-baseline gap-3">
                  <span className="w-11 shrink-0" aria-hidden="true" />
                  <span className="w-14 shrink-0 font-mono text-xs text-ink-4">
                    UNSAID
                  </span>
                  <p
                    title={row.splice.unspokenText}
                    className="min-w-0 max-w-[72ch] flex-1 truncate font-sans text-[13px] leading-5 text-ink-4"
                  >
                    {row.splice.unspokenText}
                  </p>
                </div>
              )}
            </div>
          );
        })
      )}
    </div>
  );
}
