import {
  CheckCircle,
  Crosshair,
  PhoneDisconnect,
  Radio,
  ShieldWarning
} from "@phosphor-icons/react";
import {
  formatElapsedMmSs,
  type FactKey,
  type SessionSnapshot,
  type UnitKind
} from "../../shared/protocol";

interface CadMapProps {
  snapshot: SessionSnapshot;
  callerSpeaking: boolean;
}

const UNIT_STYLE: Record<
  UnitKind,
  { stroke: string; badgeBg: string; border: string; text: string }
> = {
  FIRE: {
    stroke: "#ef4444",
    badgeBg: "#450a0a",
    border: "#f87171",
    text: "#fecaca"
  },
  EMS: {
    stroke: "#10b981",
    badgeBg: "#022c22",
    border: "#34d399",
    text: "#a7f3d0"
  },
  PATROL: {
    stroke: "#38bdf8",
    badgeBg: "#082f49",
    border: "#38bdf8",
    text: "#bae6fd"
  }
};

const FACT_ORDER: FactKey[] = [
  "location",
  "safetyDirective",
  "callback",
  "hazard"
];

export function CadMap({ snapshot, callerSpeaking }: CadMapProps) {
  const locationLocked = snapshot.facts.location.unlocked;
  const activeUnits = snapshot.units.filter((u) => u.status !== "STATION");
  const primaryActive = activeUnits[0] ?? null;

  return (
    <div className="flex flex-col gap-3">
      <div className="relative overflow-hidden rounded-lg border border-[#1f2b38] bg-[#0e141b]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1f2b38] bg-[#111820] px-4 py-2.5">
          <div className="flex items-center gap-2.5">
            <Crosshair className="h-4 w-4 text-amber-400" weight="bold" />
            <span className="font-mono text-xs font-semibold tracking-wider text-slate-200 uppercase">
              Municipal CAD Sector · {snapshot.scenarioCode}
            </span>
          </div>
          <div className="flex items-center gap-3 font-mono text-xs">
            <span
              className={
                callerSpeaking
                  ? "flex items-center gap-1.5 text-amber-300"
                  : "flex items-center gap-1.5 text-slate-400"
              }
            >
              <Radio className="h-3.5 w-3.5" weight="bold" />
              {callerSpeaking ? "CALLER TRANSMITTING" : snapshot.status}
            </span>
            <span className="rounded border border-[#243242] bg-[#0b0f14] px-2 py-0.5 text-slate-200">
              {formatElapsedMmSs(snapshot.elapsedMs)}
            </span>
          </div>
        </div>

        <div className="relative aspect-[1000/600] w-full bg-[#090d12]">
          <svg
            viewBox="0 0 1000 620"
            className="h-full w-full select-none"
            role="img"
            aria-label="Municipal dispatch street vector map"
          >
            <defs>
              <pattern
                id="cad-grid"
                width="40"
                height="40"
                patternUnits="userSpaceOnUse"
              >
                <path
                  d="M 40 0 L 0 0 0 40"
                  fill="none"
                  stroke="#131d27"
                  strokeWidth="1"
                />
              </pattern>
            </defs>

            <rect width="1000" height="620" fill="#090d12" />
            <rect width="1000" height="620" fill="url(#cad-grid)" />

            {/* Harbor basin & Redwood pond geometry */}
            <path
              d="M 0 385 Q 240 355 460 390 T 1000 365 L 1000 450 Q 740 465 480 430 T 0 440 Z"
              fill="#0c1d2c"
              stroke="#193852"
              strokeWidth="1.5"
            />
            <ellipse
              cx="840"
              cy="475"
              rx="88"
              ry="42"
              fill="#0d2233"
              stroke="#1b3e5a"
              strokeWidth="1.5"
            />

            {/* Primary municipal road arteries */}
            <g stroke="#1f2d3b" strokeLinecap="round" fill="none">
              <path d="M 60 125 L 920 140" strokeWidth="10" />
              <path d="M 95 245 L 900 245" strokeWidth="8" />
              <path d="M 65 350 L 925 350" strokeWidth="11" />
              <path d="M 90 505 L 910 505" strokeWidth="9" />
              <path d="M 260 40 L 260 580" strokeWidth="8" />
              <path d="M 485 40 L 485 580" strokeWidth="10" />
              <path d="M 690 40 L 690 580" strokeWidth="8" />
            </g>

            {/* District & street cartographic labels */}
            <g
              fill="#56687a"
              fontSize="11"
              fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
              letterSpacing="1.2"
            >
              <text x="280" y="114">NORTH OAK CORRIDOR</text>
              <text x="515" y="233">OAK ST</text>
              <text x="275" y="338">HARBOR VIADUCT (NB / MP 6)</text>
              <text x="540" y="493">EAST REDWOOD PKWY</text>
              <text x="792" y="479" fill="#3a6585">DUCK POND</text>
            </g>

            {/* Unit station depots */}
            {snapshot.units.map((unit) => (
              <g key={`depot-${unit.id}`}>
                <rect
                  x={unit.stationX - 24}
                  y={unit.stationY - 14}
                  width="48"
                  height="28"
                  rx="4"
                  fill="#101720"
                  stroke="#2a3a4b"
                  strokeWidth="1.5"
                />
                <text
                  x={unit.stationX}
                  y={unit.stationY + 4}
                  textAnchor="middle"
                  fill="#7c91a6"
                  fontSize="10"
                  fontWeight="700"
                  fontFamily="ui-monospace, monospace"
                >
                  {unit.id}
                </text>
              </g>
            ))}

            {/* Dispatched route lines */}
            {snapshot.units.map((unit) => {
              if (unit.status === "STATION") return null;
              const style = UNIT_STYLE[unit.kind];
              const pointsAttr = unit.route
                .map((p) => `${p.x},${p.y}`)
                .join(" ");
              return (
                <polyline
                  key={`route-${unit.id}`}
                  points={pointsAttr}
                  fill="none"
                  stroke={style.stroke}
                  strokeWidth="3"
                  strokeDasharray={locationLocked ? "0" : "7 6"}
                  strokeOpacity={0.85}
                />
              );
            })}

            {/* Incident reticle (wide amber sector until address locks) */}
            <g>
              {!locationLocked ? (
                <>
                  <circle
                    cx={snapshot.incidentPoint.x}
                    cy={snapshot.incidentPoint.y}
                    r="56"
                    fill="#f59e0b"
                    fillOpacity="0.08"
                    stroke="#f59e0b"
                    strokeWidth="1.5"
                    strokeDasharray="6 4"
                  />
                  <text
                    x={snapshot.incidentPoint.x}
                    y={snapshot.incidentPoint.y - 64}
                    textAnchor="middle"
                    fill="#fbbf24"
                    fontSize="11"
                    fontWeight="700"
                    fontFamily="ui-monospace, monospace"
                  >
                    APPROX SECTOR — ASK LOCATION
                  </text>
                </>
              ) : (
                <>
                  <circle
                    cx={snapshot.incidentPoint.x}
                    cy={snapshot.incidentPoint.y}
                    r="26"
                    fill="#f59e0b"
                    fillOpacity="0.16"
                    stroke="#f59e0b"
                    strokeWidth="2"
                    className="cad-pulse-ring"
                  />
                  <circle
                    cx={snapshot.incidentPoint.x}
                    cy={snapshot.incidentPoint.y}
                    r="8"
                    fill="#f59e0b"
                    stroke="#0b0f14"
                    strokeWidth="2"
                  />
                  <rect
                    x={snapshot.incidentPoint.x - 84}
                    y={snapshot.incidentPoint.y - 44}
                    width="168"
                    height="22"
                    rx="4"
                    fill="#111820"
                    stroke="#f59e0b"
                    strokeWidth="1.2"
                  />
                  <text
                    x={snapshot.incidentPoint.x}
                    y={snapshot.incidentPoint.y - 29}
                    textAnchor="middle"
                    fill="#fef3c7"
                    fontSize="10.5"
                    fontWeight="700"
                    fontFamily="ui-monospace, monospace"
                  >
                    {snapshot.incidentLabel}
                  </text>
                </>
              )}
            </g>

            {/* Live unit tokens */}
            {snapshot.units.map((unit) => {
              if (unit.status === "STATION") return null;
              const style = UNIT_STYLE[unit.kind];
              return (
                <g
                  key={`unit-${unit.id}`}
                  transform={`translate(${unit.x}, ${unit.y})`}
                >
                  <rect
                    x="-28"
                    y="-14"
                    width="56"
                    height="28"
                    rx="5"
                    fill={style.badgeBg}
                    stroke={style.border}
                    strokeWidth="2"
                  />
                  <text
                    x="0"
                    y="4"
                    textAnchor="middle"
                    fill={style.text}
                    fontSize="11"
                    fontWeight="700"
                    fontFamily="ui-monospace, monospace"
                  >
                    {unit.id}
                  </text>
                </g>
              );
            })}
          </svg>

          {/* Max 3 focal callout badges (H-13) */}
          <div className="pointer-events-none absolute inset-x-3 bottom-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
            <div className="rounded border border-[#243242] bg-[#0b0f14]/92 px-3 py-2">
              <div className="font-mono text-[11px] tracking-wider text-slate-300 uppercase">
                1. Location Lock
              </div>
              <div
                className={
                  locationLocked
                    ? "mt-0.5 truncate font-mono text-xs font-semibold text-amber-300"
                    : "mt-0.5 truncate font-mono text-xs font-semibold text-slate-300"
                }
              >
                {locationLocked ? snapshot.incidentLabel : "UNVERIFIED SECTOR"}
              </div>
            </div>

            <div className="rounded border border-[#243242] bg-[#0b0f14]/92 px-3 py-2">
              <div className="font-mono text-[11px] tracking-wider text-slate-300 uppercase">
                2. Call Control
              </div>
              <div className="mt-0.5 truncate font-mono text-xs font-semibold text-slate-100">
                {snapshot.controlTakenAtMs !== null
                  ? `BARGE-IN @ ${formatElapsedMmSs(snapshot.controlTakenAtMs)}`
                  : snapshot.interruptCount > 0
                    ? `${snapshot.interruptCount} INTERRUPT(S)`
                    : "AWAITING CUT-IN"}
              </div>
            </div>

            <div className="rounded border border-[#243242] bg-[#0b0f14]/92 px-3 py-2">
              <div className="font-mono text-[11px] tracking-wider text-slate-300 uppercase">
                3. Active Dispatch
              </div>
              <div className="mt-0.5 truncate font-mono text-xs font-semibold text-emerald-300">
                {primaryActive
                  ? primaryActive.status === "ON_SCENE"
                    ? `${primaryActive.id} ON SCENE`
                    : locationLocked && primaryActive.etaSeconds !== null
                      ? `${primaryActive.id} ETA ${primaryActive.etaSeconds}s`
                      : `${primaryActive.id} STAGING`
                  : "DTMF 1/2/3 IDLE"}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* 4-Item Protocol Verification Strip */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {FACT_ORDER.map((key) => {
          const fact = snapshot.facts[key];
          return (
            <div
              key={key}
              className={`rounded-md border px-3 py-2.5 ${
                fact.unlocked
                  ? "border-amber-500/45 bg-amber-950/20"
                  : "border-[#1f2b38] bg-[#111820]"
              }`}
            >
              <div className="flex items-center justify-between gap-1.5">
                <span className="font-mono text-[11px] font-semibold tracking-wider text-slate-300 uppercase">
                  {fact.label}
                </span>
                {fact.unlocked ? (
                  <CheckCircle
                    className="h-3.5 w-3.5 shrink-0 text-amber-400"
                    weight="fill"
                  />
                ) : (
                  <ShieldWarning
                    className="h-3.5 w-3.5 shrink-0 text-slate-400"
                    weight="regular"
                  />
                )}
              </div>
              <div className="mt-1 truncate text-xs font-medium text-slate-100">
                {fact.unlocked ? fact.value : "Pending verification"}
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-slate-300">
                {fact.unlockedAtMs !== null
                  ? `Verified ${formatElapsedMmSs(fact.unlockedAtMs)}`
                  : "Unverified"}
              </div>
            </div>
          );
        })}
      </div>

      {snapshot.status === "COMPLETED" && snapshot.completionReason && (
        <div className="flex items-center gap-2 rounded-md border border-emerald-500/40 bg-emerald-950/25 px-3 py-2 text-xs text-emerald-200">
          <PhoneDisconnect className="h-4 w-4 shrink-0" weight="bold" />
          <span>
            Call concluded ({snapshot.completionReason.replace(/_/g, " ")}) —
            forensic debrief below.
          </span>
        </div>
      )}
    </div>
  );
}
