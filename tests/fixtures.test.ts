import { describe, expect, it } from "vitest";
import {
  type ConfigStatusResponse,
  type SessionSnapshot
} from "../src/shared/protocol";
import {
  appendCallerToken,
  applyDispatcherPrompt,
  applyDtmf,
  applyInterrupt,
  applyTick,
  createInitialState,
  startSession
} from "../src/worker/scenario-engine";
import { SCENARIO_SUMMARIES } from "../src/worker/scenarios";

const T0 = 1_700_000_000_000;

function buildIdleFixture(): SessionSnapshot {
  return createInitialState(
    "board-fixture-0001",
    "330697",
    "grease-fire-oak",
    "sim",
    T0
  );
}

function buildActiveMonologueFixture(): SessionSnapshot {
  const base = createInitialState(
    "board-fixture-0002",
    "330697",
    "grease-fire-oak",
    "sim",
    T0
  );
  const started = startSession(base, "sim", T0);
  let state = started.state;
  const partial =
    "Oh god please help me the whole stove just went up in flames and the oil";
  state = appendCallerToken(state, started.turnId, partial, false);
  const ticked = applyTick(state, T0 + 3000);
  state = ticked.state;
  state.transcript[0] = {
    ...state.transcript[0]!,
    streaming: true
  };
  state.activeCallerTurnId = "caller-1";
  state.speakingUntilMs = T0 + 18_000;
  return state;
}

function buildActiveCutFixture(): SessionSnapshot {
  const base = createInitialState(
    "board-fixture-0003",
    "330697",
    "grease-fire-oak",
    "sim",
    T0
  );
  const started = startSession(base, "sim", T0);
  let state = started.state;
  state = appendCallerToken(state, started.turnId, started.openingMonologue, true);
  state = applyInterrupt(
    state,
    "Oh god please help me the whole stove just went up in flames and the oil popped...",
    3400,
    T0 + 3400
  );

  const p1 = applyDispatcherPrompt(
    state,
    "Devon, stop and listen: what is your exact street address and apartment?",
    T0 + 4500
  );
  state = p1.state;
  if (p1.plan) {
    state = appendCallerToken(
      state,
      p1.plan.turnId,
      p1.plan.deterministicReply,
      true
    );
    state.speakingUntilMs = T0 + 14_000;
  }

  state = applyDtmf(state, "1", T0 + 7000);
  state = applyTick(state, T0 + 11_000).state;
  return state;
}

function buildActiveHeldFixture(): SessionSnapshot {
  const base = createInitialState(
    "board-fixture-0004",
    "330697",
    "grease-fire-oak",
    "sim",
    T0
  );
  const started = startSession(base, "sim", T0);
  let state = started.state;
  state = appendCallerToken(state, started.turnId, started.openingMonologue, true);
  state = applyInterrupt(
    state,
    "Oh god please help me the whole stove just went up in flames and the oil popped...",
    3200,
    T0 + 3200
  );

  const p1 = applyDispatcherPrompt(
    state,
    "Do not pour water on grease! Turn the burner off, slide a metal lid over the pan.",
    T0 + 5000
  );
  state = p1.state;
  if (p1.plan) {
    state = appendCallerToken(
      state,
      p1.plan.turnId,
      p1.plan.deterministicReply,
      true
    );
  }

  state = applyDtmf(state, "1", T0 + 7500);
  state = applyTick(state, T0 + 18_000).state;
  return state;
}

function buildActiveEnrouteFixture(): SessionSnapshot {
  const base = createInitialState(
    "board-fixture-0005",
    "330697",
    "grease-fire-oak",
    "sim",
    T0
  );
  const started = startSession(base, "sim", T0);
  let state = started.state;
  state = appendCallerToken(state, started.turnId, started.openingMonologue, true);
  state = applyInterrupt(
    state,
    "Oh god please help me the whole stove just went up in flames and the oil popped...",
    3400,
    T0 + 3400
  );

  const p1 = applyDispatcherPrompt(
    state,
    "Devon, stop and listen: what is your exact street address and apartment?",
    T0 + 4500
  );
  state = p1.state;
  if (p1.plan) {
    state = appendCallerToken(
      state,
      p1.plan.turnId,
      p1.plan.deterministicReply,
      true
    );
  }

  const p2 = applyDispatcherPrompt(
    state,
    "Do not pour water on grease! Shut the burner off and put a lid over the skillet.",
    T0 + 14_000
  );
  state = p2.state;
  if (p2.plan) {
    state = appendCallerToken(
      state,
      p2.plan.turnId,
      p2.plan.deterministicReply,
      true
    );
  }

  const p3 = applyDispatcherPrompt(
    state,
    "What is burning right now and is anyone injured inside?",
    T0 + 23_000
  );
  state = p3.state;
  if (p3.plan) {
    state = appendCallerToken(
      state,
      p3.plan.turnId,
      p3.plan.deterministicReply,
      true
    );
  }

  state = applyDtmf(state, "1", T0 + 33_000);
  state = applyTick(state, T0 + 42_000).state;
  return state;
}

function buildPstnActiveFixture(): SessionSnapshot {
  const base = createInitialState(
    "board-fixture-0006",
    "330697",
    "grease-fire-oak",
    "pstn",
    T0
  );
  const started = startSession(base, "pstn", T0);
  let state = started.state;
  state = appendCallerToken(state, started.turnId, started.openingMonologue, true);
  state = applyInterrupt(
    state,
    "Oh god please help me the whole stove just went up in flames and the oil popped...",
    5800,
    T0 + 5800
  );

  const p1 = applyDispatcherPrompt(
    state,
    "What is your exact address? Do not throw water, slide a metal lid over the pan!",
    T0 + 9000
  );
  state = p1.state;
  if (p1.plan) {
    state = appendCallerToken(
      state,
      p1.plan.turnId,
      p1.plan.deterministicReply,
      true
    );
    state.speakingUntilMs = T0 + 24_000;
  }

  state = applyDtmf(state, "1", T0 + 14_000);
  state = applyTick(state, T0 + 19_000).state;
  return state;
}

function buildCompletedFullFixture(): SessionSnapshot {
  const base = createInitialState(
    "board-fixture-0007",
    "330697",
    "grease-fire-oak",
    "sim",
    T0
  );
  const started = startSession(base, "sim", T0);
  let state = started.state;
  state = appendCallerToken(state, started.turnId, started.openingMonologue, true);
  state = applyInterrupt(
    state,
    "Oh god please help me the whole stove just went up in flames and the oil popped...",
    3400,
    T0 + 3400
  );

  const p1 = applyDispatcherPrompt(
    state,
    "Devon, stop and listen: what is your exact street address and apartment?",
    T0 + 4500
  );
  state = p1.state;
  if (p1.plan) {
    state = appendCallerToken(
      state,
      p1.plan.turnId,
      p1.plan.deterministicReply,
      true
    );
  }

  const p2 = applyDispatcherPrompt(
    state,
    "Do not pour water on grease! Turn the burner off and slide a metal lid over the pan.",
    T0 + 11_000
  );
  state = p2.state;
  if (p2.plan) {
    state = appendCallerToken(
      state,
      p2.plan.turnId,
      p2.plan.deterministicReply,
      true
    );
  }

  const p3 = applyDispatcherPrompt(
    state,
    "Confirm your callback phone number and tell me if anyone is injured.",
    T0 + 18_000
  );
  state = p3.state;
  if (p3.plan) {
    state = appendCallerToken(
      state,
      p3.plan.turnId,
      p3.plan.deterministicReply,
      true
    );
  }

  state = applyDtmf(state, "1", T0 + 21_000);
  let now = T0 + 22_000;
  for (let i = 0; i < 20; i++) {
    const tick = applyTick(state, now);
    state = tick.state;
    if (tick.completed) break;
    now += 1000;
  }
  return state;
}

function buildCompletedPartialFixture(): SessionSnapshot {
  const base = createInitialState(
    "board-fixture-0008",
    "330697",
    "grease-fire-oak",
    "sim",
    T0
  );
  const started = startSession(base, "sim", T0);
  let state = started.state;
  state = appendCallerToken(state, started.turnId, started.openingMonologue, true);
  state = applyInterrupt(
    state,
    "Oh god please help me the whole stove just went up in flames and the oil popped everywhere...",
    11_000,
    T0 + 11_000
  );

  const p1 = applyDispatcherPrompt(
    state,
    "What is your exact address?",
    T0 + 13_000
  );
  state = p1.state;
  if (p1.plan) {
    state = appendCallerToken(
      state,
      p1.plan.turnId,
      p1.plan.deterministicReply,
      true
    );
  }

  state = applyDtmf(state, "1", T0 + 15_000);
  let now = T0 + 16_000;
  for (let i = 0; i < 20; i++) {
    const tick = applyTick(state, now);
    state = tick.state;
    if (tick.completed) break;
    now += 1000;
  }
  return state;
}

function buildBridgeHeldFixture(): SessionSnapshot {
  const base = createInitialState(
    "board-fixture-0009",
    "330697",
    "bridge-collision-harbor",
    "sim",
    T0
  );
  const started = startSession(base, "sim", T0);
  let state = started.state;
  state = appendCallerToken(state, started.turnId, started.openingMonologue, true);
  state = applyInterrupt(
    state,
    "Hi I just hydroplaned into the center concrete divider on the bridge...",
    3100,
    T0 + 3100
  );
  const p1 = applyDispatcherPrompt(
    state,
    "Keep your seatbelt buckled, stay inside the car with hazards on!",
    T0 + 5200
  );
  state = p1.state;
  if (p1.plan) {
    state = appendCallerToken(
      state,
      p1.plan.turnId,
      p1.plan.deterministicReply,
      true
    );
  }
  state = applyDtmf(state, "3", T0 + 7000);
  state = applyTick(state, T0 + 18_000).state;
  return state;
}

function buildBridgeEnrouteFixture(): SessionSnapshot {
  const base = createInitialState(
    "board-fixture-0010",
    "330697",
    "bridge-collision-harbor",
    "sim",
    T0
  );
  const started = startSession(base, "sim", T0);
  let state = started.state;
  state = appendCallerToken(state, started.turnId, started.openingMonologue, true);
  state = applyInterrupt(
    state,
    "Hi I just hydroplaned into the center concrete divider on the bridge...",
    3100,
    T0 + 3100
  );
  const p1 = applyDispatcherPrompt(
    state,
    "Nadia, which bridge deck, direction, and milepost are you at?",
    T0 + 4600
  );
  state = p1.state;
  if (p1.plan) {
    state = appendCallerToken(
      state,
      p1.plan.turnId,
      p1.plan.deterministicReply,
      true
    );
  }
  const p2 = applyDispatcherPrompt(
    state,
    "Keep your seatbelt buckled and turn hazard flashers on!",
    T0 + 10_000
  );
  state = p2.state;
  if (p2.plan) {
    state = appendCallerToken(
      state,
      p2.plan.turnId,
      p2.plan.deterministicReply,
      true
    );
  }
  state = applyDtmf(state, "3", T0 + 14_000);
  state = applyTick(state, T0 + 21_000).state;
  return state;
}

function buildBridgeCompletedFixture(): SessionSnapshot {
  const base = createInitialState(
    "board-fixture-0011",
    "330697",
    "bridge-collision-harbor",
    "sim",
    T0
  );
  const started = startSession(base, "sim", T0);
  let state = started.state;
  state = appendCallerToken(state, started.turnId, started.openingMonologue, true);
  state = applyInterrupt(
    state,
    "Hi I just hydroplaned into the center concrete divider on the bridge...",
    3100,
    T0 + 3100
  );
  const p1 = applyDispatcherPrompt(
    state,
    "What bridge deck and milepost are you at? Stay buckled inside!",
    T0 + 4500
  );
  state = p1.state;
  if (p1.plan) {
    state = appendCallerToken(state, p1.plan.turnId, p1.plan.deterministicReply, true);
  }
  const p2 = applyDispatcherPrompt(
    state,
    "Give me your callback phone number and tell me if anyone is injured.",
    T0 + 9500
  );
  state = p2.state;
  if (p2.plan) {
    state = appendCallerToken(state, p2.plan.turnId, p2.plan.deterministicReply, true);
  }
  state = applyDtmf(state, "3", T0 + 12_000);
  let now = T0 + 13_000;
  for (let i = 0; i < 20; i++) {
    const tick = applyTick(state, now);
    state = tick.state;
    if (tick.completed) break;
    now += 1000;
  }
  return state;
}

function buildParkHeldFixture(): SessionSnapshot {
  const base = createInitialState(
    "board-fixture-0012",
    "330697",
    "lost-child-redwood",
    "sim",
    T0
  );
  const started = startSession(base, "sim", T0);
  let state = started.state;
  state = appendCallerToken(state, started.turnId, started.openingMonologue, true);
  state = applyInterrupt(
    state,
    "Please someone pick up I turned around for thirty seconds to tie my boot...",
    3300,
    T0 + 3300
  );
  const p1 = applyDispatcherPrompt(
    state,
    "Stay right by the boathouse sign and hold your position!",
    T0 + 5000
  );
  state = p1.state;
  if (p1.plan) {
    state = appendCallerToken(state, p1.plan.turnId, p1.plan.deterministicReply, true);
  }
  state = applyDtmf(state, "3", T0 + 7000);
  state = applyTick(state, T0 + 16_000).state;
  return state;
}

function buildParkEnrouteFixture(): SessionSnapshot {
  const base = createInitialState(
    "board-fixture-0013",
    "330697",
    "lost-child-redwood",
    "sim",
    T0
  );
  const started = startSession(base, "sim", T0);
  let state = started.state;
  state = appendCallerToken(state, started.turnId, started.openingMonologue, true);
  state = applyInterrupt(
    state,
    "Please someone pick up I turned around for thirty seconds to tie my boot...",
    3300,
    T0 + 3300
  );
  const p1 = applyDispatcherPrompt(
    state,
    "Arthur, what exact park entrance and trailhead are you standing at?",
    T0 + 4600
  );
  state = p1.state;
  if (p1.plan) {
    state = appendCallerToken(state, p1.plan.turnId, p1.plan.deterministicReply, true);
  }
  const p2 = applyDispatcherPrompt(
    state,
    "Stay right by the boathouse sign! What is Leo wearing?",
    T0 + 10_000
  );
  state = p2.state;
  if (p2.plan) {
    state = appendCallerToken(state, p2.plan.turnId, p2.plan.deterministicReply, true);
  }
  state = applyDtmf(state, "3", T0 + 14_000);
  state = applyTick(state, T0 + 21_000).state;
  return state;
}

function buildParkCompletedFixture(): SessionSnapshot {
  const base = createInitialState(
    "board-fixture-0014",
    "330697",
    "lost-child-redwood",
    "sim",
    T0
  );
  const started = startSession(base, "sim", T0);
  let state = started.state;
  state = appendCallerToken(state, started.turnId, started.openingMonologue, true);
  state = applyInterrupt(
    state,
    "Please someone pick up I turned around for thirty seconds to tie my boot...",
    3300,
    T0 + 3300
  );
  const p1 = applyDispatcherPrompt(
    state,
    "What exact park trailhead are you at? Stay put at the boathouse sign!",
    T0 + 4500
  );
  state = p1.state;
  if (p1.plan) {
    state = appendCallerToken(state, p1.plan.turnId, p1.plan.deterministicReply, true);
  }
  const p2 = applyDispatcherPrompt(
    state,
    "What is Leo wearing and what is your callback phone number?",
    T0 + 9500
  );
  state = p2.state;
  if (p2.plan) {
    state = appendCallerToken(state, p2.plan.turnId, p2.plan.deterministicReply, true);
  }
  state = applyDtmf(state, "3", T0 + 12_000);
  let now = T0 + 13_000;
  for (let i = 0; i < 20; i++) {
    const tick = applyTick(state, now);
    state = tick.state;
    if (tick.completed) break;
    now += 1000;
  }
  return state;
}

describe("Engine-generated UI fixtures", () => {
  it("matches golden JSON snapshots across all 14 scenario states and config", async () => {
    const config: ConfigStatusResponse = {
      simulatorReady: true,
      pstnConfigured: true,
      webrtcConfigured: false,
      outboundEnabled: false,
      killSwitchActive: false,
      phoneNumberDisplay: "+1 (415) 555-0190",
      scenarios: SCENARIO_SUMMARIES
    };

    const fixtures: Array<[string, unknown]> = [
      ["config.json", config],
      ["idle.json", buildIdleFixture()],
      ["active-monologue.json", buildActiveMonologueFixture()],
      ["active-cut.json", buildActiveCutFixture()],
      ["active-held.json", buildActiveHeldFixture()],
      ["active-enroute.json", buildActiveEnrouteFixture()],
      ["pstn-active.json", buildPstnActiveFixture()],
      ["completed-full.json", buildCompletedFullFixture()],
      ["completed-partial.json", buildCompletedPartialFixture()],
      ["bridge-held.json", buildBridgeHeldFixture()],
      ["bridge-enroute.json", buildBridgeEnrouteFixture()],
      ["bridge-completed.json", buildBridgeCompletedFixture()],
      ["park-held.json", buildParkHeldFixture()],
      ["park-enroute.json", buildParkEnrouteFixture()],
      ["park-completed.json", buildParkCompletedFixture()]
    ];

    for (const [name, payload] of fixtures) {
      await expect(`${JSON.stringify(payload, null, 2)}\n`).toMatchFileSnapshot(
        `./fixtures/${name}`
      );
    }
  });
});
