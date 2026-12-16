import { formatElapsedMmSs, type SessionStatus, type UnitKind } from "../../shared/protocol";
import type { TapeView } from "../state/derive";

interface SignalTapeProps {
  phase: SessionStatus;
  tape: TapeView;
}

const PIP_COLORS: Record<UnitKind | "ALL", string> = {
  FIRE: "#F27A5E",
  EMS: "#4CC9A0",
  PATROL: "#6FA8F5",
  ALL: "#E6E9EE"
};

function pct(ms: number, windowMs: number): number {
  if (windowMs <= 0) return 0;
  return Math.max(0, Math.min(100, (ms / windowMs) * 100));
}

export function SignalTape({ phase, tape }: SignalTapeProps) {
  const isCompleted = phase === "COMPLETED";
  const isIdle = phase === "IDLE";
  const endPct =
    isCompleted && tape.endMs !== null ? pct(tape.endMs, tape.windowMs) : null;

  return (
    <div className="flex flex-col px-5 py-2">
      {isCompleted && tape.milestones.length > 0 && (
        <div
          data-hairline
          className="mb-2 flex flex-wrap items-center gap-x-5 gap-y-1 border-b border-hairline pb-2 text-xs"
        >
          {tape.milestones.map((m) => (
            <div key={m.id} className="inline-flex items-center gap-1.5">
              <span className="font-mono text-ink-3 tabular-nums">
                {m.timeLabel}
              </span>
              <span
                className={
                  m.kind === "cut"
                    ? "font-mono font-medium text-voice"
                    : "text-ink-2"
                }
              >
                {m.label}
              </span>
            </div>
          ))}
        </div>
      )}

      <div className="flex items-stretch gap-3">
        <div className="flex w-12 shrink-0 flex-col justify-start gap-1.5 pt-0.5 font-mono text-xs leading-none text-ink-3">
          <div>VOICE</div>
          <div>DTMF</div>
        </div>

        <div className="min-w-0 flex-1">
          <div className="relative h-8 w-full select-none">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-[15px] h-px bg-[#27303C]"
            />

            {/* T-2: 4px axis ticks along bottom instead of full-height gridlines */}
            {!isIdle &&
              tape.ticks.map((tickMs) => (
                <span
                  key={`tick-${tickMs}`}
                  aria-hidden="true"
                  className="pointer-events-none absolute bottom-0 h-1 w-px bg-hairline-strong"
                  style={{ left: `${pct(tickMs, tape.windowMs)}%` }}
                />
              ))}

            {!isIdle && (
              <>
                {/* T-4: 6px milestone ticks aligned cleanly along tape bottom */}
                {isCompleted &&
                  tape.milestones.map((m) => (
                    <span
                      key={`m-tick-${m.id}`}
                      aria-hidden="true"
                      title={`${m.timeLabel} · ${m.label}`}
                      className="pointer-events-none absolute bottom-0 h-1.5 w-px bg-ink-2/70"
                      style={{ left: `${pct(m.atMs, tape.windowMs)}%` }}
                    />
                  ))}

                {/* T-3: Measured = solid ink-3; Estimated = 1px outline box */}
                {tape.voiceSpans.map((span) => {
                  const leftPct = pct(span.startMs, tape.windowMs);
                  const rightPct = pct(span.endMs, tape.windowMs);
                  const widthPct = Math.max(0.4, rightPct - leftPct);
                  return (
                    <span
                      key={`v-${span.id}`}
                      aria-hidden="true"
                      className={`pointer-events-none absolute top-[3px] h-[10px] rounded-[1px] ${
                        span.estimated
                          ? "border border-ink-3 bg-transparent"
                          : "bg-ink-3"
                      }`}
                      style={{
                        left: `${leftPct}%`,
                        width: `${widthPct}%`
                      }}
                    />
                  );
                })}

                {/* Dispatcher utterance end-ticks */}
                {tape.dispatcherTicks.map((d) => (
                  <span
                    key={`disp-${d.id}`}
                    aria-hidden="true"
                    className="pointer-events-none absolute top-[13px] h-[5px] w-[1.5px] bg-ink-2"
                    style={{ left: `${pct(d.atMs, tape.windowMs)}%` }}
                  />
                ))}

                {/* T-1: 3px --color-voice Splice notch with 2px vertical overshoot */}
                {tape.splices.map((s) => (
                  <span
                    key={s.id}
                    data-mark="cut"
                    title={s.label}
                    className="pointer-events-none absolute top-0 h-[18px] w-[3px] -translate-x-1/2 bg-voice"
                    style={{ left: `${pct(s.atMs, tape.windowMs)}%` }}
                  />
                ))}

                {/* Silent 8px square DTMF Key Pips */}
                {tape.dtmfPips.map((pip) => (
                  <span
                    key={pip.id}
                    aria-hidden="true"
                    title={`DTMF ${pip.digit}`}
                    className="pointer-events-none absolute h-2 w-2 -translate-x-1/2 rounded-[1px]"
                    style={{
                      left: `${pct(pip.atMs, tape.windowMs)}%`,
                      top: pip.rowOffset === 0 ? "19px" : "22px",
                      backgroundColor: PIP_COLORS[pip.unitKind]
                    }}
                  />
                ))}

                {/* T-4: END line in COMPLETED */}
                {endPct !== null && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute top-0 bottom-0"
                    style={{ left: `${endPct}%` }}
                  >
                    <span className="block h-full w-px bg-ink-2" />
                  </div>
                )}

                {/* T-1 & T-4: 1px ink-3 playhead with axis triangle ONLY while ACTIVE */}
                {!isCompleted && tape.playheadMs !== null && (
                  <div
                    data-tape-playhead
                    aria-hidden="true"
                    className="pointer-events-none absolute top-0 bottom-0"
                    style={{ left: `${pct(tape.playheadMs, tape.windowMs)}%` }}
                  >
                    <span className="block h-full w-px bg-ink-3" />
                    <span className="absolute -bottom-0.5 left-1/2 block h-0 w-0 -translate-x-1/2 border-x-[4px] border-t-[5px] border-x-transparent border-t-ink-3" />
                  </div>
                )}
              </>
            )}
          </div>

          {/* Axis Labels anchored accurately at exact % coordinates */}
          <div className="relative mt-0.5 h-4 font-mono text-xs leading-none text-ink-3 tabular-nums">
            {isIdle ? (
              <span>00:00</span>
            ) : (
              <>
                {tape.ticks.map((tickMs, idx) => {
                  const leftPct = pct(tickMs, tape.windowMs);
                  if (endPct !== null && Math.abs(leftPct - endPct) < 7) {
                    return null;
                  }
                  const isFirst = idx === 0;
                  const isLast = idx === tape.ticks.length - 1;
                  return (
                    <span
                      key={`lbl-${tickMs}`}
                      className={`absolute top-0 ${
                        isFirst
                          ? "left-0"
                          : isLast
                            ? "right-0"
                            : "-translate-x-1/2"
                      }`}
                      style={
                        isFirst || isLast ? undefined : { left: `${leftPct}%` }
                      }
                    >
                      {formatElapsedMmSs(tickMs)}
                    </span>
                  );
                })}
                {endPct !== null && tape.endLabel && (
                  <span
                    className="pointer-events-none absolute top-0 -translate-x-1/2 font-mono text-xs font-medium text-ink-2"
                    style={{ left: `${endPct}%` }}
                  >
                    {tape.endLabel}
                  </span>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
