import { useEffect, useRef } from "react";
import { ChatText, Lightning } from "@phosphor-icons/react";
import {
  formatElapsedMmSs,
  type TranscriptEntry
} from "../../shared/protocol";

interface TranscriptPaneProps {
  entries: TranscriptEntry[];
  liveCallerTurn?: { turnId: string; text: string } | null;
}

export function TranscriptPane({
  entries,
  liveCallerTurn
}: TranscriptPaneProps) {
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [entries.length, liveCallerTurn?.text]);

  return (
    <div className="flex flex-col rounded-lg border border-[#1f2b38] bg-[#111820]">
      <div className="flex items-center justify-between border-b border-[#1f2b38] px-4 py-2.5">
        <div className="flex items-center gap-2">
          <ChatText className="h-4 w-4 text-amber-400" weight="bold" />
          <span className="font-mono text-xs font-semibold tracking-wider text-slate-200 uppercase">
            Live ConversationRelay Stream
          </span>
        </div>
        <span className="font-mono text-[11px] text-slate-400">
          {entries.length} events
        </span>
      </div>

      <div
        role="log"
        aria-live="polite"
        aria-label="Live call transcript"
        className="flex max-h-[300px] min-h-[210px] flex-col gap-2.5 overflow-y-auto p-3.5"
      >
        {entries.length === 0 ? (
          <div className="my-auto text-center text-xs text-slate-400">
            Answer the 911 line or dial the Twilio number to open the live
            ConversationRelay WebSocket stream.
          </div>
        ) : (
          entries.map((entry) => {
            const displayText =
              liveCallerTurn &&
              liveCallerTurn.turnId === entry.id &&
              !entry.interrupted &&
              liveCallerTurn.text.length > entry.text.length
                ? liveCallerTurn.text
                : entry.text;

            if (entry.speaker === "system") {
              return (
                <div
                  key={entry.id}
                  className="flex items-center justify-between rounded border border-emerald-500/30 bg-emerald-950/20 px-2.5 py-1.5 font-mono text-[11px] text-emerald-200"
                >
                  <span>{displayText}</span>
                  <span className="text-emerald-400/80">
                    {formatElapsedMmSs(entry.timestampMs)}
                  </span>
                </div>
              );
            }

            const isCaller = entry.speaker === "caller";
            return (
              <div
                key={entry.id}
                className={`rounded-md border px-3 py-2 text-xs ${
                  isCaller
                    ? "border-[#243242] bg-[#0c1218]"
                    : "border-amber-500/35 bg-amber-950/15"
                }`}
              >
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                  <span
                    className={
                      isCaller
                        ? "font-bold text-slate-300 uppercase"
                        : "font-bold text-amber-300 uppercase"
                    }
                  >
                    {isCaller ? "Caller (AI NPC)" : "Dispatcher (You)"}
                  </span>
                  <div className="flex items-center gap-2">
                    {entry.interrupted && (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-500/20 px-1.5 py-0.5 font-bold text-amber-300">
                        <Lightning className="h-3 w-3" weight="fill" />
                        BARGE-IN
                        {typeof entry.interruptedAfterMs === "number"
                          ? ` @ ${(entry.interruptedAfterMs / 1000).toFixed(1)}s`
                          : ""}
                      </span>
                    )}
                    <span className="text-slate-400">
                      {formatElapsedMmSs(entry.timestampMs)}
                    </span>
                  </div>
                </div>
                <p className="leading-relaxed text-slate-100">
                  {displayText || "..."}
                </p>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>
    </div>
  );
}
