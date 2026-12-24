import type {
  Point2D,
  ScenarioId,
  SessionSnapshot,
  UnitKind
} from "../../shared/protocol";
import type { IssueKey } from "../state/derive";

interface MapProps {
  snapshot: SessionSnapshot;
  activeIssue: IssueKey | null;
}

const UNIT_COLOR: Record<UnitKind, string> = {
  FIRE: "#F27A5E",
  EMS: "#4CC9A0",
  PATROL: "#6FA8F5"
};

// Extended perimeter road geometry (-160..1160 x -160..760) avoids edge clipping
const BASE_ARTERIALS: Array<{ points: string; width: number }> = [
  { points: "-160,121 1160,144", width: 13 },
  { points: "-160,245 1160,245", width: 11 },
  { points: "-160,350 1160,350", width: 14 },
  { points: "-160,505 1160,505", width: 12 },
  { points: "260,-160 260,760", width: 11 },
  { points: "485,-160 485,760", width: 13 },
  { points: "690,-160 690,760", width: 11 }
];

const CITY_PARCELS: Array<[number, number, number, number]> = [
  [-90, -100, 330, 204],
  [278, -100, 189, 206],
  [503, -100, 169, 210],
  [708, -100, 380, 214],
  [-90, 146, 330, 82],
  [278, 148, 189, 80],
  [503, 152, 169, 76],
  [708, 156, 380, 72],
  [-90, 262, 330, 70],
  [278, 262, 189, 70],
  [503, 262, 169, 70],
  [708, 262, 380, 70],
  [-90, 522, 330, 190],
  [278, 522, 189, 190],
  [503, 522, 169, 190]
];

function computeTagWidth(text: string): number {
  return Math.ceil(text.length * 9.1 + 24);
}

// Deterministic non-overlapping tag anchors per scenario (zero hardcoded widths)
const MAP_LABELS: Record<
  ScenarioId,
  {
    incidentTag: { x: number; y: number; leaderFrom?: Point2D };
    sectorTag: { x: number; y: number };
  }
> = {
  "grease-fire-oak": {
    incidentTag: { x: 656, y: 235 },
    sectorTag: { x: 508, y: 308 }
  },
  "bridge-collision-harbor": {
    incidentTag: {
      x: 500,
      y: 386,
      leaderFrom: { x: 485, y: 368 }
    },
    sectorTag: { x: 386, y: 416 }
  },
  "lost-child-redwood": {
    incidentTag: {
      x: 678,
      y: 524,
      leaderFrom: { x: 760, y: 458 }
    },
    sectorTag: { x: 662, y: 524 }
  }
};

function pointsToString(pts: Point2D[]): string {
  return pts.map((p) => `${p.x},${p.y}`).join(" ");
}

export function CadMap({ snapshot, activeIssue }: MapProps) {
  const isIdle = snapshot.status === "IDLE";
  const locationLocked = snapshot.facts.location.unlocked;
  const escalatedUnresolved =
    Boolean(snapshot.escalatedAtMs) && !snapshot.facts.safetyDirective.unlocked;
  const routeLines = snapshot.units.map((u) => ({
    id: u.id,
    kind: u.kind,
    points: pointsToString(u.route)
  }));
  const labelAnchor = MAP_LABELS[snapshot.scenarioId];
  const incidentWidth = computeTagWidth(snapshot.incidentLabel);
  const sectorText = "Location unverified";
  const sectorWidth = computeTagWidth(sectorText);
  const showParkLabel = snapshot.scenarioId !== "lost-child-redwood";

  return (
    <svg
      viewBox="0 0 1000 620"
      preserveAspectRatio="xMidYMid meet"
      style={{ overflow: "visible" }}
      className="h-full max-h-full w-full max-w-full aspect-[1000/620] select-none bg-plane-0"
      role="img"
      aria-label="Municipal CAD street vector map"
    >
      {/* Systematic city block parcels */}
      <g fill="#101419">
        {CITY_PARCELS.map(([x, y, w, h], idx) => (
          <rect key={`parcel-${idx}`} x={x} y={y} width={w} height={h} rx="3" />
        ))}
      </g>

      {/* Redwood Park polygon extending past right bleed */}
      <rect
        x="706"
        y="418"
        width="390"
        height="182"
        rx="14"
        fill="#0F1A16"
        stroke="#192C25"
        strokeWidth="1.5"
      />

      {/* Harbor River */}
      <path
        d="M-160 408 C80 385 300 365 430 335 C470 326 520 326 560 338 C650 362 760 370 1160 342 L1160 392 C780 418 660 410 560 382 C520 372 470 372 430 382 C300 412 80 434 -160 456 Z"
        fill="#0E1E2E"
        stroke="#1C3952"
        strokeWidth="1.5"
      />

      {/* Duck Pond */}
      <ellipse
        cx="852"
        cy="462"
        rx="76"
        ry="31"
        fill="#0E1E2E"
        stroke="#1C3952"
        strokeWidth="1.5"
      />

      {/* Two-pass street network casing */}
      <g fill="none" stroke="#0A0C0F" strokeLinecap="round" strokeLinejoin="round">
        {routeLines.map((rl) => (
          <polyline key={`casing-${rl.id}`} points={rl.points} strokeWidth="14" />
        ))}
        {BASE_ARTERIALS.map((road, idx) => (
          <polyline
            key={`arterial-casing-${idx}`}
            points={road.points}
            strokeWidth={road.width + 6}
          />
        ))}
      </g>

      {/* Two-pass street network fill */}
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        {routeLines.map((rl) => (
          <polyline
            key={`street-${rl.id}`}
            points={rl.points}
            stroke="#232A33"
            strokeWidth="9"
          />
        ))}
        {BASE_ARTERIALS.map((road, idx) => (
          <polyline
            key={`arterial-${idx}`}
            points={road.points}
            stroke="#2B333E"
            strokeWidth={road.width}
          />
        ))}
      </g>

      {/* Bridge deck edge rails */}
      <g fill="none" stroke="#394352" strokeWidth="1.5">
        <line x1="420" y1="341" x2="565" y2="341" />
        <line x1="420" y1="359" x2="565" y2="359" />
      </g>

      {/* Street & landmark labels */}
      <g
        fill="#838D9C"
        fontSize="15"
        fontWeight="500"
        fontFamily="IBM Plex Mono, ui-monospace, monospace"
        letterSpacing="0.8"
      >
        <text data-map-label="street-north-oak" x="520" y="102">
          NORTH OAK CORRIDOR
        </text>
        <text data-map-label="street-oak" x="305" y="232">
          OAK ST
        </text>
        <text data-map-label="street-viaduct" x="72" y="330">
          HARBOR VIADUCT
        </text>
        <text data-map-label="street-redwood" x="278" y="542">
          EAST REDWOOD PKWY
        </text>
        {showParkLabel && (
          <text
            data-map-label="park-redwood"
            x="852"
            y="548"
            textAnchor="middle"
            fill="#5D8475"
          >
            REDWOOD PARK
          </text>
        )}
        <text
          data-map-label="pond-duck"
          x={snapshot.scenarioId === "lost-child-redwood" ? "876" : "852"}
          y="467"
          textAnchor="middle"
          fill="#5C85A8"
        >
          DUCK POND
        </text>
        <text data-map-label="river-harbor" x="115" y="424" fill="#5C85A8">
          HARBOR RIVER
        </text>
      </g>

      {/* North arrow */}
      <g data-map-label="north-arrow" transform="translate(948, 36)">
        <path d="M 0 -9 L 5 4 L -5 4 Z" fill="#A8B1BE" />
        <text
          x="11"
          y="3"
          fill="#838D9C"
          fontSize="14"
          fontWeight="600"
          fontFamily="IBM Plex Mono, monospace"
        >
          N
        </text>
      </g>

      {/* Active routes drawn underneath station depots */}
      {!isIdle &&
        snapshot.units.map((unit) => {
          if (unit.status === "STATION") return null;
          const color = UNIT_COLOR[unit.kind];
          return (
            <polyline
              key={`active-route-${unit.id}`}
              points={pointsToString(unit.route)}
              fill="none"
              stroke={color}
              strokeWidth="3.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeDasharray={locationLocked ? undefined : "8 6"}
              strokeOpacity={locationLocked ? 0.9 : 0.72}
            />
          );
        })}

      {/* Station depots above routes */}
      {snapshot.units.map((unit) => {
        const departed = !isIdle && unit.status !== "STATION";
        return (
          <g
            key={`depot-${unit.id}`}
            data-map-label={`station-${unit.id}`}
          >
            <rect
              x={unit.stationX - 28}
              y={unit.stationY - 15}
              width="56"
              height="30"
              rx="4"
              fill="#12161B"
              stroke={departed ? "#272E38" : "#333B48"}
              strokeWidth="1.5"
            />
            <text
              x={unit.stationX}
              y={unit.stationY + 5}
              textAnchor="middle"
              fill={departed ? "#5C6573" : "#838D9C"}
              fontSize="15"
              fontWeight="600"
              fontFamily="IBM Plex Mono, monospace"
            >
              {unit.id}
            </text>
          </g>
        );
      })}

      {/* Incident marker */}
      {!isIdle && (
        <g>
          {!locationLocked ? (
            <>
              <circle
                data-map-obstacle="sector-circle"
                cx={snapshot.incidentPoint.x}
                cy={snapshot.incidentPoint.y}
                r="52"
                fill={escalatedUnresolved ? "#EF5B4F" : "#F2B33D"}
                fillOpacity={escalatedUnresolved ? "0.1" : "0.06"}
                stroke={escalatedUnresolved ? "#EF5B4F" : "#F2B33D"}
                strokeWidth="2"
                strokeDasharray="7 5"
              />
              <circle
                cx={snapshot.incidentPoint.x}
                cy={snapshot.incidentPoint.y}
                r="4"
                fill="#F2B33D"
              />
              <g
                data-map-label="sector-tag"
                data-tone={activeIssue === "location" ? "caution" : undefined}
                data-issue={activeIssue === "location" ? "location" : undefined}
              >
                <rect
                  x={labelAnchor.sectorTag.x}
                  y={labelAnchor.sectorTag.y}
                  width={sectorWidth}
                  height="26"
                  rx="4"
                  fill="#12161B"
                  stroke="#F2B33D"
                  strokeWidth="1.2"
                />
                <text
                  x={labelAnchor.sectorTag.x + sectorWidth / 2}
                  y={labelAnchor.sectorTag.y + 18}
                  textAnchor="middle"
                  fill="#F2B33D"
                  fontSize="14"
                  fontWeight="600"
                  fontFamily="IBM Plex Mono, monospace"
                >
                  {sectorText}
                </text>
              </g>
            </>
          ) : (
            <>
              <g
                transform={`translate(${snapshot.incidentPoint.x}, ${snapshot.incidentPoint.y})`}
              >
                {escalatedUnresolved && (
                  <circle
                    cx="0"
                    cy="0"
                    r="34"
                    fill="#EF5B4F"
                    fillOpacity="0.12"
                    stroke="#EF5B4F"
                    strokeWidth="2"
                    strokeDasharray="6 4"
                  />
                )}
                <circle
                  cx="0"
                  cy="0"
                  r="18"
                  fill={escalatedUnresolved ? "#EF5B4F" : "#E6E9EE"}
                  fillOpacity="0.12"
                  stroke={escalatedUnresolved ? "#EF5B4F" : "#E6E9EE"}
                  strokeWidth="2"
                />
                <line x1="-24" y1="0" x2="-12" y2="0" stroke="#E6E9EE" strokeWidth="2" />
                <line x1="12" y1="0" x2="24" y2="0" stroke="#E6E9EE" strokeWidth="2" />
                <line x1="0" y1="-24" x2="0" y2="-12" stroke="#E6E9EE" strokeWidth="2" />
                <line x1="0" y1="12" x2="0" y2="24" stroke="#E6E9EE" strokeWidth="2" />
                <circle cx="0" cy="0" r="5" fill="#E6E9EE" />
              </g>
              {labelAnchor.incidentTag.leaderFrom && (
                <line
                  x1={labelAnchor.incidentTag.leaderFrom.x}
                  y1={labelAnchor.incidentTag.leaderFrom.y}
                  x2={
                    snapshot.scenarioId === "bridge-collision-harbor"
                      ? labelAnchor.incidentTag.x
                      : labelAnchor.incidentTag.leaderFrom.x
                  }
                  y2={labelAnchor.incidentTag.y + (snapshot.scenarioId === "bridge-collision-harbor" ? 12 : 0)}
                  stroke="#465163"
                  strokeWidth="1.2"
                />
              )}
              <g data-map-label="incident-tag">
                <rect
                  x={labelAnchor.incidentTag.x}
                  y={labelAnchor.incidentTag.y}
                  width={incidentWidth}
                  height="28"
                  rx="4"
                  fill="#12161B"
                  stroke="#465163"
                  strokeWidth="1.2"
                />
                <text
                  x={labelAnchor.incidentTag.x + 12}
                  y={labelAnchor.incidentTag.y + 19}
                  textAnchor="start"
                  fill="#E6E9EE"
                  fontSize="15"
                  fontWeight="600"
                  fontFamily="IBM Plex Mono, monospace"
                >
                  {snapshot.incidentLabel}
                </text>
              </g>
            </>
          )}
        </g>
      )}

      {/* Single unit ID token on map */}
      {!isIdle &&
        snapshot.units.map((unit) => {
          if (unit.status === "STATION") return null;
          const color = UNIT_COLOR[unit.kind];
          const isHeld = unit.status === "EN_ROUTE" && !locationLocked;
          const isOnScene = unit.status === "ON_SCENE";

          return (
            <g
              key={`unit-${unit.id}`}
              data-map-label={`unit-${unit.id}`}
              style={{
                transform: `translate(${unit.x}px, ${unit.y}px)`,
                transition: "transform 1000ms linear"
              }}
            >
              <rect
                x="-32"
                y="-15"
                width="64"
                height="30"
                rx="4"
                fill={isOnScene ? color : "#1A1F26"}
                stroke={isHeld ? "#F2B33D" : color}
                strokeWidth="2"
              />
              <text
                x="0"
                y="5"
                textAnchor="middle"
                fill={isOnScene ? "#0A0C0F" : "#E6E9EE"}
                fontSize="15"
                fontWeight="600"
                fontFamily="IBM Plex Mono, monospace"
              >
                {unit.id}
              </text>
            </g>
          );
        })}
    </svg>
  );
}
