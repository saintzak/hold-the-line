import type { ChannelCaps, NextActionView } from "../state/derive";

interface ProtocolPromptProps {
  nextAction: NextActionView;
  caps: ChannelCaps;
  onSendUtterance: (utterance: string) => void;
}

export function ProtocolPrompt({
  nextAction,
  caps,
  onSendUtterance
}: ProtocolPromptProps) {
  const canClickUtterances = caps.textInput;
  const clickablePrimary = canClickUtterances && nextAction.primaryUtterance;

  // Consistent curly-quote framing for spoken next actions across Sim, Phone, and Browser modes
  const displayPrompt = nextAction.primaryUtterance
    ? `\u201C${nextAction.promptText}\u201D`
    : nextAction.promptText;

  return (
    <div
      data-hairline
      className="relative border-t border-hairline bg-plane-1 px-5 py-3"
    >
      <span
        aria-hidden="true"
        className={`absolute inset-y-2.5 left-0 w-[2px] ${
          nextAction.isCaution ? "bg-caution" : "bg-hairline-strong"
        }`}
      />

      <div className="flex items-start gap-2.5">
        <span
          data-tone={nextAction.isCaution ? "caution" : undefined}
          data-issue={nextAction.isCaution ? nextAction.issue : undefined}
          className={`mt-0.5 shrink-0 font-mono text-xs font-semibold tracking-wide ${
            nextAction.isCaution ? "text-caution" : "text-ink-3"
          }`}
        >
          {nextAction.isCaution ? "NEXT" : "HOLD"}
        </span>

        {clickablePrimary ? (
          <button
            type="button"
            onClick={() => onSendUtterance(clickablePrimary.utterance)}
            className="text-left text-[15px] leading-snug font-medium text-ink-1 transition hover:text-caution"
          >
            {displayPrompt}
          </button>
        ) : (
          <p className="text-[15px] leading-snug font-medium text-ink-1">
            {displayPrompt}
          </p>
        )}
      </div>

      {nextAction.secondaryUtterances.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-3">
          {nextAction.secondaryUtterances.map((item, idx) => (
            <span key={item.id} className="inline-flex items-center gap-3">
              {idx > 0 && <span aria-hidden="true">·</span>}
              {canClickUtterances ? (
                <button
                  type="button"
                  title={item.utterance}
                  onClick={() => onSendUtterance(item.utterance)}
                  className="text-ink-3 transition hover:text-ink-1"
                >
                  {item.label}
                </button>
              ) : (
                <span title={item.utterance} className="text-ink-3">
                  {item.label}
                </span>
              )}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
