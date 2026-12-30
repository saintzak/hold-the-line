# Hold the Line

Emergency call-control training simulator built for the **Twilio Voice AI Hackathon** (Track 2: The Voice-First NPC).

Instead of putting an AI behind a customer support hotline, **Hold the Line** puts the AI on the panicked caller side and puts you in the 911 dispatcher seat. You cut in mid-monologue (`interrupt`) to take command of the call, ask directly for verified facts, stop dangerous caller impulses, and silently route responders over **dual-channel DTMF tones** (`1` Fire, `2` EMS, `3` Patrol, `9` All) while watching units stage and arrive on a municipal CAD street map.

## Call Live Demo

![Hold the Line dispatch console](docs/console-preview.png)

- **Web Console:** https://hold-the-line.hsk-radar-tu.workers.dev
- **Live phone line and browser call (judges):** The US phone number and access code are in the private Devpost testing instructions. Live calls run on prepaid credit with a daily limit, so the line can pause during judging. Browser Practice does not use that credit and stays available.
- **Browser Practice (no login required):** Open the console and click **Answer line** (or press `Space`) to run all 3 emergencies against Cloudflare Durable Objects and live Gemini dialogue.

### How to Call in 3 Steps

1. Dial the US number from the Devpost testing instructions. Before the menu opens, a short greeting states that this is not 911, that the caller is an AI in a training simulation, and that your speech is turned into text.
2. Press **`1`** (Apartment Kitchen Fire), **`2`** (Harbor Bridge Spinout), **`3`** (Missing Child at Redwood Park), or **`0`** followed by your 6-digit Board Link Code from the web console to sync the live CAD map.
3. Speak your dispatcher greeting after the ring tone (`ring.mp3`), cut in mid-monologue to calm the caller, press **`1`**, **`2`**, **`3`**, or **`9`** to dispatch units without interrupting caller speech, and stay on for the post-call narrator debrief (`1` retry, `2` next scenario).

## Judging Criteria Alignment

| Criterion (20% each) | Implementation & Verifiable Proof |
| :--- | :--- |
| **Technological Implementation** | Native Twilio `ConversationRelay` (`interrupt`, `prompt`, `dtmf`, `play` SFX, `HandoffData`), `<Gather>` scenario menu and 6-digit board linking, `StatusCallback` lease cleanup, WebRTC Voice SDK (`src/worker/index.ts`), SQLite Durable Object state and Hibernation (`src/worker/call-session-do.ts`, `src/worker/budget-guard-do.ts`), dual-provider streaming LLM with cooldown fallback and `p50`/`p90` latency tracking (`src/worker/llm-gateway.ts`), verified by `151` Vitest unit tests (`12` files) and `verify-e2e.mjs`. |
| **Design** | Zero-login landing state with Simulator, Phone, and Browser call channels paired with a two-pane PSAP dispatch workstation (`1366px` to `1920px` desktop and `390px` mobile responsive layout), CAD vector map with escalation danger halos (`src/client/ui/Map.tsx`), `CUT +Xs` + `UNSAID` transcript (`src/client/ui/VoiceLog.tsx`), and dual-channel `VOICE`/`DTMF` Signal Tape (`src/client/ui/SignalTape.tsx`), verified across `60` Playwright checks. |
| **Potential Impact** | Zero-setup drill for emergency telecommunicators, volunteer crisis responders, and dispatch trainees practicing panic de-escalation, address verification, and non-blocking radio staging across 3 incident scenarios without paid phone charges during browser practice. |
| **Innovation / Idea** | Reverses the voice-agent role: the AI caller generates urgency while the human dispatcher practices scored mid-monologue barge-in (`interrupt`), consequence escalation at `25s`, hybrid regex plus LLM `[[L,C,H,S]]` fact reveal tags, and out-of-band DTMF unit dispatch (`1`/`2`/`3`/`9`). |
| **Presentation** | Real US Twilio line for judges, 3 distinct ElevenLabs caller voices plus an Amazon Polly narrator debrief loop (`1` retry / `2` next), ambient ring/radio/siren MP3 cues, graceful `KILL_SWITCH` fallback paths (`src/client/ui/LineQueue.tsx`), and a live Cloudflare deployment. |

## Track 2 Differentiators

- **3 Distinct Caller Voices + Narrator Debrief Loop:** Each scenario runs its own ElevenLabs voice (Devon Kowalski, Nadia Okafor, Arthur Pendelton) via `ConversationRelay`, while post-call scoring and coaching tips switch to Amazon Polly (`Polly.Matthew-Neural`) using `HandoffData` on `<Connect action>`, followed by a `<Gather>` prompt (`1` retry, `2` next scenario).
- **Live Answering Window & Audio Cues:** Live PSTN/WebRTC calls omit `welcomeGreeting` to avoid cutting off the opening panic monologue. Twilio plays `public/audio/ring.mp3` first and waits for the dispatcher greeting before starting the caller monologue, plays `radio-dispatch.mp3` after a DTMF dispatch and `siren-approach.mp3` when the primary unit reaches `ETA <= 6s`. Both cues wait until the caller has stopped talking, so a cue never cuts off a sentence. `events="speaker-events"` tells the session when the dispatcher is speaking, so the caller does not talk over a question or end the call in the middle of one.
- **Scored Barge-In & Non-Interrupting DTMF:** `interruptible="speech"`, `dtmfDetection="true"`, and `reportInputDuringAgentSpeech="dtmf"` let dispatchers interrupt panic mid-sentence (recording `CUT +Xs` and verbatim `UNSAID` remainder) while routing units on the keypad without silencing caller audio.
- **Whole-Sentence Turns:** Twilio `turnDetection` decides when the dispatcher has finished. If a sentence still arrives in pieces before the caller has been heard, the session joins the pieces into one turn and carries over any fact the dispatcher has not heard yet.
- **25-Second Consequence Escalation:** If the dispatcher misses the life-safety directive by `25s`, the incident escalates in-character (cabinets ignite, passing truck clips mirror, grandfather leaves trailhead), panic spikes to `>= 96`, and the CAD incident marker switches to a red danger halo.
- **Hybrid Fact Extraction & Latency Telemetry:** Deterministic regex gating combines with streaming LLM `[[L,C,H,S]]` bracket tags (stripped before TTS) so natural dispatcher phrasings count accurately. A tag alone earns nothing: `src/worker/fact-credit.ts` checks it against what the dispatcher said, so a phone number the caller blurts out scores only after the dispatcher asks for it or reads it back. If `gemini-3.5-flash-lite` refuses a request or has not started within `750 ms`, `gemini-3.1-flash-lite` is asked in the same turn, and a scripted line takes over when neither starts within `2 s`. The live site uses the free Gemini tier, which limits requests per minute and per day (`500` a day for the primary model), so callers can fall back to scripted lines on a busy day; scoring does not depend on the model being available. A directly requested fact is spoken before the model answers. Review sheets display measured `AI p50 / p90` time to first word for replies the model starts.
- **Calendar-Aware Budget Guard:** `BudgetGuardDO` caps live usage at `15 min/day` before judging, lifts the cap to `45 min/day` during `Feb 4 to Feb 16, 2027`, limits callers to `12` calls per `24h` window and `3` minutes per call, holds back an `$18.00` balance reserve for judges until February 4, 2027 (then a `$1.00` floor), refreshes the Twilio balance on a daily Cron Trigger (`0 12 * * *`), and releases call leases via `/api/twilio/status`.

## Architecture

```
(A) US PSTN inbound number   --> spoken notice --> <Gather numDigits="1"> (1/2/3 or 0 board link)
(B) Browser WebRTC SDK        --+-> BudgetGuardDO (15m/45m daily cap, 12/24h quota, judging reserve)
(C) Optional US Outbound      --+        |
                                         v
                    <Play> ring.mp3 --> <Connect action="/api/twilio/connect-action">
                                          <ConversationRelay interruptible="speech" dtmfDetection="true">
                                            | (wss:// /ws/relay + X-Twilio-Signature + mode tag)
                                            v
                               CallSessionDO (SQLite Durable Object + Hibernation persistence)
                                 |-- Holds opening monologue during live answering window
                                 |-- Aborts active LLM stream immediately on `interrupt`
                                 |-- Hybrid regex + [[L,C,H,S]] tag parser & 25s escalation
                                 |-- Injects radio-dispatch.mp3 & siren-approach.mp3 via `play`
                                 +-- Sends HandoffData grade/tip to Polly narrator post-call loop
```

### Scenarios (3 Replayable Shifts, 3-Minute Cap)

1. `Kitchen fire`: Apartment Kitchen Grease Fire (`418 Oak Street, Apt 4B`, Devon Kowalski, stop water pour)
2. `Disabled vehicle · bridge`: Harbor Bridge Blind-Lane Spinout (`Northbound Harbor Bridge, MP 6`, Nadia Okafor, stay belted inside vehicle)
3. `Missing child · park`: Missing Child at Redwood Trailhead (`East Boathouse Trail`, Arthur Pendelton, hold last-seen position)

### Security & Budget Controls

- **Inbound Call Guard:** Cold PSTN calls run through the 1-digit `<Gather>` menu ending in `<Hangup/>` before any Durable Object lease or WebSocket relay opens, blocking robocall drain.
- **Browser WebRTC Gate:** Requires a server-side `JUDGE_ACCESS_CODE` (`>= 16` chars, provided only in private judging notes) to mint 10-minute Twilio Voice SDK tokens. Atomic rate limiting caps wrong attempts at `10/IP` and `200` global per 15 minutes; valid codes refund their attempt.
- **Outbound Disabled by Default:** `OUTBOUND_ENABLED=false` unless explicitly enabled; restricts targets to standard `+1` US/Canada numbers (`TimeLimit=330`, destination quota, high-risk NANP area codes blocked).
- **Signature & Frame Validation:** All Twilio webhooks and live `/ws/relay` upgrades validate `X-Twilio-Signature`; WebSocket frames cap at `16 KB`; `KILL_SWITCH=true` or reaching the balance floor returns a clean spoken fallback.

## Local Setup & Browser Practice Mode

The repository ships a zero-cost **Browser Practice Simulator** (`src/client/lib/simulator-relay.ts`) that speaks the exact ConversationRelay JSON WebSocket protocol (`setup`, `text`, `interrupt`, `prompt`, `dtmf`, `play`, `end`) over `/ws/relay?mode=sim`, paired with browser Web Speech TTS/STT and synthesized WebAudio DTMF tones.

### Prerequisites

- Node.js `>= 22.13`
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

Copy `.dev.vars.example` to `.dev.vars` (never commit `.dev.vars`) and populate `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`, `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET`, `TWILIO_TWIML_APP_SID`, `JUDGE_ACCESS_CODE` (`>= 16` characters), `CALLER_HASH_SALT`, and optionally `GROQ_API_KEY` / `GEMINI_API_KEY`. When LLM keys are omitted or exceed the first-token timeout, the worker falls back automatically to its deterministic character dialogue engine.

## Verification

Run type generation and checks, production build, Vitest unit tests, Wrangler WebSocket E2E verification, and Playwright UI geometry tests:

```bash
npm run typecheck
npm run build
npm test
node scripts/verify-e2e.mjs
npm run test:e2e:ui
```

## Privacy

- **Notice and consent:** Phone, browser, and outbound calls state that this is a simulation with an AI caller, not 911, and that speech is turned into text, before the conversation starts. Staying on the line means you agree. A retry in the same call repeats a short reminder.
- **What is processed:** Twilio and its speech providers convert live-call audio to text and back. The text of the conversation goes to Google Gemini to write the caller's replies. In browser practice, your browser's own speech recognition handles the microphone. These providers apply their own retention policies.
- **What this app stores:** The transcript, dispatch actions, and score for each session. It does not record call audio. Phone numbers and IP addresses are kept only as keyed hashes, for call and rate limits.
- **Deletion:** An alarm deletes the session 24 hours after the call ends. Those hashes expire after 24 hours and are removed at the next call check or the daily cleanup, so within 48 hours. Cloudflare can keep point-in-time recovery copies of deleted rows for up to 30 days.
- Please use made-up details. Do not share real personal, medical, or emergency information.

## Disclaimer

Hold the Line is a fictionalized training and technical demonstration simulation using synthetic addresses, phone numbers (`555-01xx`), and generic call-control checks. It is not affiliated with or certified under proprietary emergency dispatch medical or fire protocol systems.
