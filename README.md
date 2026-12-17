# Hold the Line

Emergency call-control training simulator built for the **Twilio Voice AI Hackathon** (Track 2: The Voice-First NPC).

Instead of putting an AI behind a customer support hotline, **Hold the Line** puts the AI on the panicked caller side and puts you in the 911 dispatcher seat. You cut in mid-monologue (`interrupt`) to take command of the call, ask directly for verified facts, stop dangerous caller impulses, and silently route responders over **dual-channel DTMF tones** (`1` Fire, `2` EMS, `3` Patrol, `9` All) while watching units stage and arrive on a municipal CAD street map.

## Live Demo

![Hold the Line dispatch console](docs/console-preview.png)

- **Web Console & Simulator:** https://hold-the-line.hsk-radar-tu.workers.dev
- Select the **Simulator** tab and click **Answer line** (or press `Space`) in your browser to run all 3 emergencies against Cloudflare Durable Objects and live Gemini dialogue.

## Judging Criteria Alignment

| Criterion (20% each) | Implementation & Verifiable Proof |
| :--- | :--- |
| **Technological Implementation** | Native Twilio `ConversationRelay` (`interrupt`, `prompt`, `dtmf`), `<Gather>` board linking, WebRTC Voice SDK (`src/worker/index.ts`), SQLite Durable Object state & Hibernation (`src/worker/call-session-do.ts`, `src/worker/budget-guard-do.ts`), dual-provider streaming LLM + cooldown fallback (`src/worker/llm-gateway.ts`), verified by `35` Vitest unit tests and Wrangler E2E suite. |
| **Design** | Two-pane PSAP dispatch workstation (`1366px`-`1920px` zero-scroll desktop and `390px` responsive mobile layout) with non-overlapping CAD vector map (`src/client/ui/Map.tsx`), `CUT +Xs` + `UNSAID` transcript view (`src/client/ui/VoiceLog.tsx`), and dual-channel `VOICE`/`DTMF` Signal Tape (`src/client/ui/SignalTape.tsx`), verified across `56` Playwright checks. |
| **Potential Impact** | Zero-setup training drill for emergency telecommunicators, volunteer crisis responders, and dispatch trainees practicing panic de-escalation, address locking, and non-blocking radio unit staging across 3 incident types without paid call fees during browser practice. |
| **Innovation / Idea** | Reverses the standard voice-agent polarity: the AI caller generates high-urgency panic while the human operator drills live speech barge-in (`interrupt`), question-gated information extraction, and concurrent out-of-band DTMF dispatch (`1`/`2`/`3`/`9`). |
| **Presentation** | One-click browser simulator with zero login wall (`Space` to answer, `Space` to barge in, clickable `NEXT` hints), graceful `KILL_SWITCH` / fallback paths (`src/client/ui/LineQueue.tsx`), live hosted deployment, and verifiable PSTN/WebRTC phone workflow. |

## Overview

- **Track:** Track 2: The Voice-First NPC
- **Twilio Primitives:** `ConversationRelay` (`<Connect><ConversationRelay>` WebSocket JSON stream, `interruptible="speech"`, `dtmfDetection="true"`, `hints`, `<Parameter>`), `<Gather>` 6-digit board linking, `Twilio Voice JS SDK` browser calling, Programmable Voice TwiML
- **Workstation Console:** Two-pane CAD dispatch desk featuring a municipal street map with staged unit progression, a time-coded Voice Log with `CUT +Xs` splice marks and `UNSAID` caller remainders, a dual-channel `VOICE`/`DTMF` Signal Tape, and self-hosted IBM Plex typography
- **Runtime:** Cloudflare Workers + SQLite-backed Durable Objects (`CallSessionDO` per board session with WebSocket Hibernation metadata and `ping`/`pong` auto-response, `BudgetGuardDO` for concurrency, daily caps, and atomic IP/global auth throttling) + React 19 + Tailwind CSS v4
- **Scenarios (3 Replayable 90-120s Shifts):**
  1. `Kitchen fire`: Apartment Kitchen Grease Fire (`418 Oak Street, Apt 4B`, stop water pour)
  2. `Disabled vehicle · bridge`: Harbor Bridge Blind-Lane Spinout (`Northbound Harbor Bridge, MP 6`, keep seatbelt locked)
  3. `Missing child · park`: Missing Child at Redwood Trailhead (`East Boathouse Trail`, hold last-seen perimeter)

## Architecture

```
(A) US PSTN Phone Number  --> <Gather numDigits="6"> (links optional 6-digit board code)
(B) Browser WebRTC SDK    --+-> BudgetGuardDO (concurrency, 45m/day cap, atomic auth limits)
(C) Optional US Outbound  --+        |
                                     v
                       TwiML <Connect><ConversationRelay>
                                     | (wss:// /ws/relay + X-Twilio-Signature + mode tag)
                                     v
                      CallSessionDO (SQLite Durable Object + Hibernation persistence)
                        |-- AbortController cancels LLM stream immediately on `interrupt`
                        |-- Records measured cut timestamps & computes `unspokenText` remainder
                        |-- Question-gated fact extractor + staged unit routing (`alarm()`)
                        +-- Broadcasts live state via `/ws/board` (404/4404 purge recovery)
```

### Dual-Channel Barge-In & Budget Protection

1. **Exact Interrupt Synchronization:** When a dispatcher talks over the AI NPC, ConversationRelay emits `{ "type": "interrupt", "utteranceUntilInterrupt": "..." }`. `CallSessionDO` immediately aborts active token generation, truncates the stored transcript turn verbatim, persists the remaining unvoiced tail (`unspokenText`), and records measured cut timestamps so subsequent LLM responses stay anchored to heard speech.
2. **Non-Interrupting DTMF Dispatch:** `<ConversationRelay interruptible="speech" dtmfDetection="true">` allows key presses (`1`, `2`, `3`, `9`) to stage Fire, EMS, and Patrol units on the CAD map without cutting off caller speech, holding units at `35%` perimeter progress until the dispatcher locks the incident address.
3. **Three-Path Judge Testing + Budget Guard:**
   - **Call from phone:** Dial the Twilio US number and optionally enter your 6-digit Board Link Code via `<Gather>` (or press `#` for solo audio). Protected by HMAC-hashed caller quotas, 5-minute call limit, and post-speech idle hangup.
   - **Call from browser (WebRTC):** Access-code gated `@twilio/voice-sdk` fallback (120s token TTL). Enforces a 16-character minimum `JUDGE_ACCESS_CODE` and atomic rate limiting (`10` wrong attempts/IP and `200` global per 15 minutes; valid codes refund their attempt).
   - **Optional US/Canada Outbound (`OUTBOUND_ENABLED=false` by default):** Restricted to standard `+1` North American numbers (`TimeLimit=330`, destination daily cap, outbound lease reuse across webhook callbacks, rejecting international and high-risk NANP area codes such as `900`, `809`, `876`).
   - **Global Circuit Breaker:** On-demand (60s cached) Twilio Balance check failing safe below `$4.00`, `45 min/day` live cap, `3` max concurrent calls, `16 KB` WebSocket frame cap, `30/10m` IP session creation limit, or `KILL_SWITCH=true` serves a graceful fallback.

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

Open the local URL printed in your terminal (`https://hold-the-line.localhost` when `portless` is installed globally, or direct fallback `http://127.0.0.1:8787` on a clean environment). Run `npm run dev:direct` to force direct HTTP without `portless`.

### Optional Live Twilio & LLM Credentials

Copy `.dev.vars.example` to `.dev.vars` (never commit `.dev.vars`) and populate `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`, `JUDGE_ACCESS_CODE` (`>= 16` characters), `CALLER_HASH_SALT`, and optionally `GROQ_API_KEY` / `GEMINI_API_KEY`. When LLM keys are omitted or exceed the first-token timeout, the worker falls back automatically to its deterministic character dialogue engine.

## Verification

Run type generation & checks, production build, Vitest unit tests, Wrangler WebSocket E2E verification, and Playwright UI geometry tests:

```bash
npm run typecheck
npm run build
npm test
node scripts/verify-e2e.mjs
npm run test:e2e:ui
```

## Disclaimer

Hold the Line is a fictionalized training and technical demonstration simulation using synthetic addresses, phone numbers (`555-01xx`), and generic call-control checks. It is not affiliated with or certified under proprietary emergency dispatch medical/fire protocol systems.
