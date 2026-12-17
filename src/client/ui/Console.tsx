import { Headset } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import type { SessionMode, SessionStatus } from "../../shared/protocol";
import type { BoardLinkState } from "../net/boardSocket";

interface ConsoleProps {
  phase: SessionStatus;
  mode: SessionMode;
  linkState: BoardLinkState;
  leftTop: ReactNode;
  leftBottom: ReactNode;
  rightPane: ReactNode;
  bottomTape: ReactNode;
}

function formatModeBadge(mode: SessionMode): string {
  switch (mode) {
    case "pstn":
      return "PHONE · ConversationRelay";
    case "webrtc":
      return "BROWSER · ConversationRelay";
    case "outbound":
      return "CALLBACK · ConversationRelay";
    case "sim":
    default:
      return "SIM · Local Relay";
  }
}

export function Console({
  phase,
  mode,
  linkState,
  leftTop,
  leftBottom,
  rightPane,
  bottomTape
}: ConsoleProps) {
  const linkLabel =
    linkState === "linked"
      ? "Linked"
      : linkState === "reconnecting"
        ? "Reconnecting..."
        : linkState === "offline"
          ? "Offline"
          : "Connecting...";

  // Keep linked status neutral so abnormal states stand out
  const linkDotColor =
    linkState === "linked"
      ? "bg-ink-3"
      : linkState === "reconnecting"
        ? "bg-caution"
        : linkState === "offline"
          ? "bg-danger"
          : "bg-ink-4";

  return (
    <div className="grid min-h-[100dvh] w-full grid-rows-[auto_minmax(0,1fr)_auto] bg-plane-0 text-ink-1 lg:h-[100dvh] lg:grid-rows-[44px_minmax(0,1fr)_auto] lg:overflow-hidden">
      <header
        data-hairline
        className="flex min-h-[44px] flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-hairline bg-plane-1 px-4 py-1.5 lg:h-11 lg:flex-nowrap lg:px-5 lg:py-0"
      >
        <div className="flex items-center gap-3">
          <div className="flex h-7 w-7 items-center justify-center rounded-[4px] border border-hairline bg-plane-2 text-ink-1">
            <Headset className="h-4 w-4" weight="bold" />
          </div>
          <span className="text-[15px] font-semibold tracking-tight text-ink-1">
            Hold the Line
          </span>
          <span className="hidden rounded-[4px] border border-hairline bg-plane-2 px-2 py-0.5 font-mono text-xs tracking-wider text-ink-3 uppercase sm:inline-block">
            TRAINING SIMULATION
          </span>
        </div>

        <div className="flex items-center gap-3 text-xs">
          <span
            data-link={linkState}
            className="inline-flex items-center gap-1.5 font-mono text-ink-2"
          >
            <span
              className={`inline-block h-2 w-2 rounded-full ${linkDotColor}`}
              aria-hidden="true"
            />
            <span>{linkLabel}</span>
          </span>

          {phase !== "IDLE" && (
            <span className="rounded-[4px] border border-hairline bg-plane-2 px-2.5 py-1 font-mono text-xs text-ink-2">
              {formatModeBadge(mode)}
            </span>
          )}
        </div>
      </header>

      <main className="grid min-h-0 grid-cols-1 lg:grid-cols-12">
        <section
          data-hairline
          aria-label="CAD Dispatch Sector"
          className="grid min-h-0 grid-rows-[auto_auto] border-b border-hairline bg-plane-0 lg:col-span-7 lg:grid-rows-[minmax(0,1fr)_auto] lg:border-r lg:border-b-0"
        >
          <div className="flex min-h-0 aspect-[1000/620] items-center justify-center overflow-hidden bg-plane-0 lg:aspect-auto">
            {leftTop}
          </div>
          <div data-hairline className="border-t border-hairline bg-plane-1">
            {leftBottom}
          </div>
        </section>

        <section
          aria-label="Voice Call-Control Desk"
          className="flex min-h-0 flex-col bg-plane-1 lg:col-span-5 lg:overflow-hidden"
        >
          {rightPane}
        </section>
      </main>

      <footer
        data-hairline
        aria-label="Dual-Channel Signal Tape"
        className="border-t border-hairline bg-plane-1"
      >
        {bottomTape}
      </footer>
    </div>
  );
}
