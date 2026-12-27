// Kept out of index.ts because the Workers runtime rejects non-handler exports
// from the entry module.

export const FULL_CALL_NOTICE =
  "Hold the Line. This is not 911. It is a training simulation with an AI caller. In a real emergency, hang up and dial 911. Your speech is turned into text. By staying on the line, you agree.";

export const RETRY_CALL_NOTICE =
  "Reminder: AI simulation, not 911. Your speech is still turned into text.";

/**
 * Every route that opens a relay must state how the caller was informed:
 * "full" and "retry" speak the notice first, "menu" means the inbound menu
 * already played the full notice earlier in the same call.
 */
export type CallNotice = "full" | "retry" | "menu";
