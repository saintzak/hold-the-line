import type { SessionStatus } from "../../shared/protocol";
import type { IntakeSlotView } from "../state/derive";

interface IntakeStripProps {
  phase: SessionStatus;
  slots: IntakeSlotView[];
}

export function IntakeStrip({ phase, slots }: IntakeStripProps) {
  const isIdle = phase === "IDLE";

  return (
    <div
      aria-label="Structured intake verification"
      className="grid min-h-[82px] grid-cols-2 sm:grid-cols-4"
    >
      {slots.map((slot, index) => {
        const isCaution = slot.tone === "caution";
        return (
          <div
            key={slot.key}
            data-hairline
            className={`relative flex min-w-0 flex-col justify-between px-4 py-2.5 ${
              index < slots.length - 1 ? "border-r border-hairline" : ""
            } ${index >= 2 ? "border-t border-hairline sm:border-t-0" : ""}`}
          >
            {/* A-2: Caution on left rule ONLY (no amber value text) */}
            {isCaution && (
              <span
                aria-hidden="true"
                data-tone="caution"
                data-issue={slot.issue ?? undefined}
                className="absolute inset-y-2 left-0 w-[2px] bg-caution"
              />
            )}

            <div
              className={`font-mono text-xs font-medium tracking-wide ${
                isIdle ? "text-ink-4" : "text-ink-3"
              }`}
            >
              {slot.label}
            </div>

            {!isIdle && (
              <>
                <div
                  data-fit="intake"
                  title={slot.value}
                  className={`mt-1 line-clamp-2 text-[13px] leading-[17px] font-medium ${
                    slot.unlocked ? "text-ink-1" : "text-ink-2"
                  }`}
                >
                  {slot.value}
                </div>
                <div className="mt-0.5 font-mono text-xs text-ink-3 tabular-nums">
                  {slot.stamp}
                </div>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
