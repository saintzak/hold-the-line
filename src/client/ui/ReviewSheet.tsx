import { useState } from "react";
import { ArrowClockwise, Check, DownloadSimple, X } from "@phosphor-icons/react";
import {
  formatElapsedMmSs,
  type SessionSnapshot
} from "../../shared/protocol";
import {
  deriveProtocolOutcome,
  formatDebriefMarkdown,
  type LogRowView
} from "../state/derive";
import { VoiceLog } from "./VoiceLog";

interface ReviewSheetProps {
  snapshot: SessionSnapshot;
  logRows: LogRowView[];
  onRetry: () => void;
  onNextScenario: () => void;
}

export function ReviewSheet({
  snapshot,
  logRows,
  onRetry,
  onNextScenario
}: ReviewSheetProps) {
  const [tab, setTab] = useState<"debrief" | "transcript">("debrief");
  const debrief = snapshot.debrief;
  const outcome = deriveProtocolOutcome(debrief);

  function handleExportMarkdown() {
    const markdown = formatDebriefMarkdown(snapshot);
    const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const stamp = formatElapsedMmSs(snapshot.elapsedMs).replace(":", "");
    link.href = url;
    link.download = `hold-the-line_${snapshot.scenarioId}_${stamp}.md`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-plane-1">
      <div
        data-hairline
        className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline px-5 py-3.5"
      >
        <div>
          <div className="flex items-baseline gap-3">
            <span className="font-mono text-[28px] leading-none font-semibold text-ink-1 tabular-nums">
              {debrief ? `${debrief.totalScore}/100` : "--/100"}
            </span>
            <span
              className={`text-sm font-medium ${
                outcome.tone === "missed" ? "text-danger" : "text-ink-1"
              }`}
            >
              {outcome.statusLabel}
            </span>
          </div>
          <div className="mt-1 text-xs text-ink-3">
            {snapshot.scenarioCode} · {snapshot.callerName} ·{" "}
            {formatElapsedMmSs(snapshot.elapsedMs)}
            {debrief?.medianLatencyMs != null
              ? ` · AI p50 ${debrief.medianLatencyMs}ms`
              : ""}
            {debrief?.p90LatencyMs != null
              ? ` / p90 ${debrief.p90LatencyMs}ms`
              : ""}
          </div>
        </div>

        <div
          data-hairline
          role="tablist"
          aria-label="Review panel view"
          className="inline-flex border border-hairline bg-plane-0 p-0.5"
        >
          <button
            role="tab"
            aria-selected={tab === "debrief"}
            type="button"
            onClick={() => setTab("debrief")}
            className={`relative rounded-[4px] px-3 py-1.5 text-xs font-medium transition ${
              tab === "debrief"
                ? "bg-plane-2 text-ink-1"
                : "text-ink-3 hover:text-ink-1"
            }`}
          >
            <span>Debrief</span>
            {tab === "debrief" && (
              <span
                aria-hidden="true"
                className="absolute inset-x-1.5 bottom-0 h-[2px] bg-ink-1"
              />
            )}
          </button>
          <button
            role="tab"
            aria-selected={tab === "transcript"}
            type="button"
            onClick={() => setTab("transcript")}
            className={`relative rounded-[4px] px-3 py-1.5 text-xs font-medium transition ${
              tab === "transcript"
                ? "bg-plane-2 text-ink-1"
                : "text-ink-3 hover:text-ink-1"
            }`}
          >
            <span>Transcript</span>
            {tab === "transcript" && (
              <span
                aria-hidden="true"
                className="absolute inset-x-1.5 bottom-0 h-[2px] bg-ink-1"
              />
            )}
          </button>
        </div>
      </div>

      {/* Main Content */}
      {tab === "debrief" ? (
        <div className="flex min-h-0 flex-1 flex-col justify-between overflow-y-auto px-5 py-3">
          {debrief && (
            <p className="mb-2 text-sm leading-snug text-ink-2">
              {debrief.summary}
            </p>
          )}

          <div
            data-hairline
            className="divide-y divide-hairline border-y border-hairline"
          >
            {(debrief?.items ?? []).map((item) => {
              const ts =
                typeof item.timestampMs === "number"
                  ? formatElapsedMmSs(item.timestampMs)
                  : item.timestampLabel;
              return (
                <div key={item.id} className="flex items-start gap-3 py-2.5">
                  <span className="mt-0.5 shrink-0">
                    {item.passed ? (
                      <Check
                        className="h-4 w-4 text-ink-2"
                        weight="bold"
                        aria-label="Passed"
                      />
                    ) : (
                      <X
                        className="h-4 w-4 text-danger"
                        weight="bold"
                        aria-label="Missed"
                      />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-sm font-medium text-ink-1">
                        {item.label}
                      </span>
                      <span className="shrink-0 font-mono text-xs text-ink-2 tabular-nums">
                        {ts} · {item.score}/{item.maxScore}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs leading-relaxed text-ink-3">
                      {item.evidence}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <VoiceLog rows={logRows} callerSpeaking={false} />
      )}

      {/* Footer Actions */}
      <div
        data-hairline
        className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline px-5 py-3"
      >
        <button
          type="button"
          onClick={handleExportMarkdown}
          className="inline-flex h-9 items-center gap-1.5 rounded-[4px] border border-hairline bg-plane-2 px-3 text-xs font-medium text-ink-1 transition hover:border-hairline-strong"
        >
          <DownloadSimple className="h-3.5 w-3.5" weight="bold" />
          <span>Export report (.md)</span>
        </button>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex h-9 items-center gap-1.5 rounded-[4px] border border-hairline bg-plane-2 px-3 text-xs font-medium text-ink-2 transition hover:border-hairline-strong hover:text-ink-1"
          >
            <ArrowClockwise className="h-3.5 w-3.5" weight="bold" />
            <span>Retry</span>
          </button>
          <button
            type="button"
            onClick={onNextScenario}
            className="inline-flex h-9 items-center rounded-[4px] bg-ink-1 px-3.5 text-xs font-semibold text-plane-0 transition hover:bg-white"
          >
            Next scenario
          </button>
        </div>
      </div>
    </div>
  );
}
