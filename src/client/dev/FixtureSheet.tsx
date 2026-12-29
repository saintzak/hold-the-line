import configFixture from "../../../tests/fixtures/config.json";
import idleFixture from "../../../tests/fixtures/idle.json";
import activeMonologueFixture from "../../../tests/fixtures/active-monologue.json";
import activeCutFixture from "../../../tests/fixtures/active-cut.json";
import activeHeldFixture from "../../../tests/fixtures/active-held.json";
import activeEnrouteFixture from "../../../tests/fixtures/active-enroute.json";
import pstnActiveFixture from "../../../tests/fixtures/pstn-active.json";
import completedFullFixture from "../../../tests/fixtures/completed-full.json";
import completedPartialFixture from "../../../tests/fixtures/completed-partial.json";
import bridgeHeldFixture from "../../../tests/fixtures/bridge-held.json";
import bridgeEnrouteFixture from "../../../tests/fixtures/bridge-enroute.json";
import bridgeCompletedFixture from "../../../tests/fixtures/bridge-completed.json";
import parkHeldFixture from "../../../tests/fixtures/park-held.json";
import parkEnrouteFixture from "../../../tests/fixtures/park-enroute.json";
import parkCompletedFixture from "../../../tests/fixtures/park-completed.json";
import type { ConfigStatusResponse, SessionSnapshot } from "../../shared/protocol";
import { formatElapsedMmSs } from "../../shared/protocol";
import {
  deriveCaps,
  deriveDistress,
  deriveIntake,
  deriveLogRows,
  deriveNextAction,
  derivePhase,
  deriveTape,
  deriveUnitKeys
} from "../state/derive";
import { ActiveDesk } from "../ui/ActiveDesk";
import { Console } from "../ui/Console";
import { IntakeStrip } from "../ui/IntakeStrip";
import { LineQueue, type IdleChannelMode } from "../ui/LineQueue";
import { CadMap } from "../ui/Map";
import { ReviewSheet } from "../ui/ReviewSheet";
import { SignalTape } from "../ui/SignalTape";

const FIXTURES: Record<string, SessionSnapshot> = {
  idle: idleFixture as unknown as SessionSnapshot,
  "idle-phone": idleFixture as unknown as SessionSnapshot,
  "idle-browser": idleFixture as unknown as SessionSnapshot,
  "active-monologue": activeMonologueFixture as unknown as SessionSnapshot,
  "active-cut": activeCutFixture as unknown as SessionSnapshot,
  "active-held": activeHeldFixture as unknown as SessionSnapshot,
  "active-enroute": activeEnrouteFixture as unknown as SessionSnapshot,
  "pstn-active": pstnActiveFixture as unknown as SessionSnapshot,
  "completed-full": completedFullFixture as unknown as SessionSnapshot,
  "completed-partial": completedPartialFixture as unknown as SessionSnapshot,
  "bridge-held": bridgeHeldFixture as unknown as SessionSnapshot,
  "bridge-enroute": bridgeEnrouteFixture as unknown as SessionSnapshot,
  "bridge-completed": bridgeCompletedFixture as unknown as SessionSnapshot,
  "park-held": parkHeldFixture as unknown as SessionSnapshot,
  "park-enroute": parkEnrouteFixture as unknown as SessionSnapshot,
  "park-completed": parkCompletedFixture as unknown as SessionSnapshot
};

function parseFixtureName(): string {
  const hash = window.location.hash;
  const match = hash.match(/fixtures=([a-z0-9-]+)/i);
  const key = match?.[1] ?? "active-enroute";
  return key in FIXTURES ? key : "active-enroute";
}

export default function FixtureSheet() {
  const fixtureName = parseFixtureName();
  const snapshot = FIXTURES[fixtureName]!;
  const config = configFixture as unknown as ConfigStatusResponse;

  const phase = derivePhase(snapshot);
  const caps = deriveCaps(snapshot.mode, true);
  const callerSpeaking =
    snapshot.status === "ACTIVE" &&
    snapshot.speakingUntilMs !== null &&
    (snapshot.serverNowMs ??
      (snapshot.startedAtMs ?? 0) + snapshot.elapsedMs) <
      snapshot.speakingUntilMs;

  const nextAction = deriveNextAction(
    snapshot,
    config.scenarios,
    callerSpeaking
  );
  const activeIssue = nextAction?.isCaution ? nextAction.issue : null;
  const intakeSlots = deriveIntake(snapshot, activeIssue);
  const logRows = deriveLogRows(snapshot, null);
  const tape = deriveTape(snapshot, snapshot.elapsedMs);
  const unitKeys = deriveUnitKeys(snapshot, activeIssue, config.scenarios);
  const distress = deriveDistress(snapshot.panicLevel);

  const selectedIdleMode: IdleChannelMode =
    fixtureName === "idle-phone"
      ? "pstn"
      : fixtureName === "idle-browser"
        ? "webrtc"
        : snapshot.mode === "pstn"
          ? "pstn"
          : "sim";

  const noop = () => {};
  const noopAsync = async () => {};

  const rightPane =
    phase === "IDLE" ? (
      <LineQueue
        config={config}
        snapshot={snapshot}
        selectedMode={selectedIdleMode}
        onSelectMode={noop}
        onSelectScenario={noop}
        onAnswerSim={noop}
        onStartWebRtc={noopAsync}
        onTriggerOutbound={noopAsync}
        boardReady
        webrtcBusy={false}
        errorMessage={null}
      />
    ) : phase === "ACTIVE" && nextAction ? (
      <ActiveDesk
        snapshot={snapshot}
        scenarios={config.scenarios}
        clockLabel={formatElapsedMmSs(snapshot.elapsedMs)}
        callerSpeaking={callerSpeaking}
        micListening={false}
        muted={false}
        caps={caps}
        distress={distress}
        logRows={logRows}
        nextAction={nextAction}
        unitKeys={unitKeys}
        onToggleMute={noop}
        onManualBargeIn={noop}
        onStartPtt={noop}
        onStopPtt={noop}
        onSendUtterance={noop}
        onDispatchDigit={noop}
        onEndCall={noop}
        channelMessage={null}
      />
    ) : (
      <ReviewSheet
        snapshot={snapshot}
        logRows={logRows}
        onRetry={noop}
        onNextScenario={noop}
      />
    );

  return (
    <Console
      phase={phase}
      mode={snapshot.mode}
      linkState="linked"
      leftTop={<CadMap snapshot={snapshot} activeIssue={activeIssue} />}
      leftBottom={<IntakeStrip phase={phase} slots={intakeSlots} />}
      rightPane={rightPane}
      bottomTape={<SignalTape phase={phase} tape={tape} />}
    />
  );
}
