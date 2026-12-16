import { ArrowClockwise, CheckCircle, ClipboardText, XCircle } from "@phosphor-icons/react";
import {
  formatElapsedMmSs,
  type DebriefReport
} from "../../shared/protocol";

interface DebriefPanelProps {
  debrief: DebriefReport;
  onReplayNext: () => void;
}

export function DebriefPanel({ debrief, onReplayNext }: DebriefPanelProps) {
  return (
    <section
      aria-label="Post-call forensic debrief"
      className="rounded-lg border border-amber-500/50 bg-[#111820] p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#1f2b38] pb-4">
        <div>
          <div className="flex items-center gap-2 font-mono text-xs font-semibold tracking-wider text-amber-400 uppercase">
            <ClipboardText className="h-4 w-4" weight="bold" />
            <span>Forensic Call-Control Debrief</span>
          </div>
          <p className="mt-1.5 max-w-2xl text-sm text-slate-200">
            {debrief.summary}
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="rounded-md border border-[#243242] bg-[#0b0f14] px-3.5 py-2 text-right font-mono">
            <div className="text-[10px] text-slate-400 uppercase">Score</div>
            <div className="text-xl font-bold text-slate-100">
              {debrief.totalScore}/100
            </div>
          </div>
          <div className="rounded-md border border-amber-500/60 bg-amber-500/15 px-4 py-2 text-center font-mono">
            <div className="text-[10px] text-amber-300 uppercase">Grade</div>
            <div className="text-xl font-bold text-amber-300">
              {debrief.grade}
            </div>
          </div>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3">
        {debrief.items.map((item) => (
          <div
            key={item.id}
            className={`rounded-md border p-3 ${
              item.passed
                ? "border-emerald-500/35 bg-emerald-950/15"
                : "border-red-500/35 bg-red-950/15"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
                {item.passed ? (
                  <CheckCircle
                    className="h-4 w-4 shrink-0 text-emerald-400"
                    weight="fill"
                  />
                ) : (
                  <XCircle
                    className="h-4 w-4 shrink-0 text-red-400"
                    weight="fill"
                  />
                )}
                <span>{item.label}</span>
              </div>
              <span className="font-mono text-xs font-bold text-slate-200">
                {item.score}/{item.maxScore}
              </span>
            </div>
            <div className="mt-1 font-mono text-[10px] text-slate-400">
              Timestamp: {item.timestampLabel}
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-300">
              {item.evidence}
            </p>
          </div>
        ))}
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[#1f2b38] pt-3.5">
        <span className="text-[11px] text-slate-400">
          Training simulation only — synthetic scenarios, not a substitute for
          certified emergency dispatch protocols. Shift duration:{" "}
          <span className="font-mono text-slate-200">
            {formatElapsedMmSs(debrief.durationMs)}
          </span>
        </span>
        <button
          type="button"
          onClick={onReplayNext}
          className="flex items-center gap-2 rounded-md bg-amber-500 px-4 py-2 text-xs font-bold text-slate-950 transition hover:bg-amber-400 active:scale-[0.98]"
        >
          <ArrowClockwise className="h-4 w-4" weight="bold" />
          <span>Run Next Scenario</span>
        </button>
      </div>
    </section>
  );
}
