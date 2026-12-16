# Hold the Line

Role-reversed 911 emergency call-control simulator built for the **Twilio Voice AI Hackathon** (Track 2: The Voice-First NPC).

Instead of putting an AI behind a standard support hotline, **Hold the Line** puts the AI on the panicked end of the line and puts the caller/judge in the 911 dispatcher seat. You must **barge in (`interrupt`)** mid-monologue to take command of the call, extract critical facts, prevent dangerous caller impulses, and silently route responders using **dual-channel DTMF tones** (`1` Fire, `2` EMS, `3` Patrol, `9` All) while watching units move across a real-time municipal CAD map.

## Overview

- **Track:** Track 2 — The Voice-First NPC (with practical dispatch call-control training impact)
- **Twilio Primitives:** `ConversationRelay` (`<Connect><ConversationRelay>` WebSocket JSON stream, `interruptible="speech"`, `dtmfDetection="true"`, `hints`, `<Parameter>`), `<Gather>` 6-digit board linking, `Twilio Voice JS SDK` browser calling, Programmable Voice TwiML
- **Runtime:** Cloudflare Workers + SQLite-backed Durable Objects (`CallSessionDO` per board session, `BudgetGuardDO` for concurrency, daily minute caps, and abuse protection) + React 19 + Tailwind CSS v4
- **Scenarios (3 Replayable 90-120s Shifts):**
  1. `10-70 ALFA` — Apartment Kitchen Grease Fire (`418 Oak Street, Apt 4B`, stop water pour)
  2. `10-50 BRAVO` — Harbor Bridge Blind-Lane Spinout (`Northbound Harbor Bridge, MP 6`, keep seatbelt locked)
  3. `10-57 CHARLIE` — Missing Child at Redwood Trailhead (`East Boathouse Trail`, hold last-seen perimeter)

## Architecture

```
(A) US PSTN Phone Number  ─► <Gather numDigits="6"> (links optional 6-digit board code)
(B) Browser WebRTC SDK    ─┼─► BudgetGuardDO (max 3 concurrent, 45 min/day, balance floor)
(C) Optional US Outbound  ─┘          │
                                      ▼
                        TwiML <Connect><ConversationRelay>
                                      │ (wss:// /ws/relay + X-Twilio-Signature)
                                      ▼
                       CallSessionDO (1 SQLite Durable Object per board session)
                         ├── AbortController cancels LLM stream immediately on `interrupt`
                         ├── Truncates assistant turn verbatim to `utteranceUntilInterrupt`
                         ├── Deterministic scenario engine + DTMF unit movement (`alarm()`)
                         └── Broadcasts live state via `/ws/board` to Municipal CAD UI
```

### Dual-Channel Barge-In & Budget Protection

1. **Exact Interrupt Synchronization:** When a caller talks over the AI NPC, ConversationRelay emits `{ "type": "interrupt", "utteranceUntilInterrupt": "..." }`. `CallSessionDO` immediately aborts active token generation and truncates the stored transcript turn to the exact spoken prefix so the model never hallucinates unspoken lines.
2. **Non-Interrupting DTMF Dispatch:** `<ConversationRelay interruptible="speech" dtmfDetection="true">` allows key presses (`1`, `2`, `3`, `9`) to route Fire, EMS, and Patrol units silently on the CAD map without cutting off caller speech.
3. **Three-Path Judge Testing + Budget Guard:**
   - **Call from phone:** Dial the Twilio US number and optionally enter your 6-digit Board Link Code via `<Gather>` (or press `#` for solo audio). Protected by HMAC-hashed caller quotas, 5-minute call limit, and post-speech idle hangup.
   - **Call from browser (WebRTC):** Access-code gated `@twilio/voice-sdk` fallback (120s token TTL) for international judges with zero PSTN toll cost.
   - **Optional US/Canada Outbound (`OUTBOUND_ENABLED=false` by default):** Restricted to standard `+1` North American numbers (`TimeLimit=330`, destination daily cap, rejecting international and high-risk NANP area codes such as `900`, `809`, `876`).
   - **Global Circuit Breaker:** On-demand (60s cached) Twilio Balance check below `$4.00`, `45 min/day` live cap, `3` max concurrent calls, or `KILL_SWITCH=true` serves a graceful `<Say>` fallback.

## Local Setup & Browser Practice Mode

The project includes a zero-cost **Browser Practice Simulator** (`src/client/lib/simulator-relay.ts`) that speaks the exact ConversationRelay JSON WebSocket protocol (`setup`, `text`, `interrupt`, `prompt`, `dtmf`, `end`) over `/ws/relay?mode=sim`, paired with browser Web Speech TTS/STT and synthesized WebAudio DTMF tones.

### Prerequisites

- Node.js `>= 22`
- `npm`

### Run Locally

```bash
npm install
npm run typecheck
npm run build
npm run dev
```

Open the URL printed by `portless` (for example `https://hold-the-line.localhost` or `https://hold-the-line.localhost:1355`), or run `npm run dev:direct` for `http://127.0.0.1:8787`.

### Optional Live Twilio & LLM Credentials

Copy `.dev.vars.example` to `.dev.vars` (never commit `.dev.vars`) and populate `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`, `JUDGE_ACCESS_CODE`, `CALLER_HASH_SALT`, and optionally `GROQ_API_KEY` / `GEMINI_API_KEY`. When LLM keys are omitted or exceed the `1,200ms` first-token timeout, the worker falls back automatically to its deterministic character dialogue engine. *(Note: Phase 1 validates the worker, Durable Objects, security guards, and browser WebSocket simulator locally; live Twilio PSTN call verification occurs upon promo upgrade.)*

## Verification

Run type generation & checks, production build, unit tests, and live `wrangler dev` WebSocket end-to-end verification:

```bash
npm run typecheck
npm run build
npm test
node scripts/verify-e2e.mjs
```

## Disclaimer

Hold the Line is a fictionalized training and technical demonstration simulation using synthetic addresses, phone numbers (`555-01xx`), and generic call-control checks. It is not affiliated with or certified under proprietary emergency dispatch medical/fire protocol systems.
