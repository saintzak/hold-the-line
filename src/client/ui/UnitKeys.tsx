import type { UnitKind } from "../../shared/protocol";
import type { ChannelCaps, UnitKeyView } from "../state/derive";

interface UnitKeysProps {
  keys: UnitKeyView[];
  caps: ChannelCaps;
  onDispatchDigit: (digit: string) => void;
}

const LED_STYLE: Record<UnitKind | "ALL", string> = {
  FIRE: "bg-fire",
  EMS: "bg-ems",
  PATROL: "bg-patrol",
  ALL: "bg-ink-1"
};

export function UnitKeys({ keys, caps, onDispatchDigit }: UnitKeysProps) {
  return (
    <div
      data-hairline
      className="flex min-h-[82px] flex-col justify-center border-t border-hairline bg-plane-1 px-4 py-2.5 lg:px-5"
    >
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        {keys.map((key) => {
          const isCaution = key.tone === "caution";
          const isHeld = key.state === "held";
          const isEnRoute = key.state === "en_route";
          const isOnScene = key.state === "on_scene";

          const ledClass = isHeld
            ? "bg-caution led-held-pulse"
            : isEnRoute || isOnScene
              ? LED_STYLE[key.unitKind]
              : "bg-transparent border border-hairline-strong";

          const keyBody = (
            <>
              <div className="flex w-full items-center justify-between gap-1.5">
                <div className="flex min-w-0 items-baseline gap-2">
                  <span className="font-mono text-[20px] leading-none font-semibold text-ink-1 tabular-nums">
                    {key.digit}
                  </span>
                  <span className="truncate font-mono text-sm font-medium text-ink-2">
                    {key.id}
                  </span>
                </div>
                <span
                  aria-hidden="true"
                  data-tone={isCaution ? "caution" : undefined}
                  data-issue={isCaution && key.issue ? key.issue : undefined}
                  className={`h-2 w-2 shrink-0 rounded-[1px] ${ledClass}`}
                />
              </div>

              <div
                data-fit="unit-status"
                data-eta={key.etaLabel ? key.etaLabel : undefined}
                className={`truncate font-mono text-xs tabular-nums ${
                  isEnRoute || isOnScene ? "text-ink-1" : "text-ink-2"
                }`}
              >
                {key.statusLabel}
              </div>
            </>
          );

          // Render flat non-interactive status keys in Phone mode (DTMF happens on user keypad)
          if (!caps.boardDtmf) {
            return (
              <div
                key={key.digit}
                data-unit={key.id}
                data-state={key.state}
                className="flex h-14 min-w-0 flex-col justify-between bg-plane-1 px-2 py-2 text-left"
              >
                {keyBody}
              </div>
            );
          }

          return (
            <button
              key={key.digit}
              type="button"
              onClick={() => onDispatchDigit(key.digit)}
              data-unit={key.id}
              data-state={key.state}
              className="flex h-14 min-w-0 flex-col justify-between rounded-[4px] border border-hairline bg-plane-2 px-3 py-2 text-left shadow-[inset_0_1px_0_rgba(255,255,255,0.03)] transition hover:border-hairline-strong active:translate-y-px"
            >
              {keyBody}
            </button>
          );
        })}
      </div>

      {!caps.boardDtmf && (
        <div className="mt-1.5 text-xs text-ink-3">
          Press 1, 2, 3 or 9 on your phone keypad.
        </div>
      )}
    </div>
  );
}
