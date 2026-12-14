import type { GroundControlPoint } from "../domain/types";
import type { RoadCandidateCapture } from "./roadCandidateCapture";
import { redactExportText } from "./pointDataExport";

const SOURCE = "OpenFreeMap / OpenMapTiles / OpenStreetMap contributors";
const MAX_CAPTURED_POINTS = 20;
const MAX_CANDIDATES = 3;
const MAX_DISTANCE_METERS = 100;
const MAX_LATITUDE = 85.0511287798;

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function location(value: unknown): value is { longitude: number; latitude: number } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const point = value as Record<string, unknown>;
  return (
    finite(point.longitude) &&
    Math.abs(point.longitude) <= 180 &&
    finite(point.latitude) &&
    Math.abs(point.latitude) <= MAX_LATITUDE
  );
}

function name(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = redactExportText(value)
    // eslint-disable-next-line no-control-regex -- strip untrusted tile controls and bidi formatting.
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(
      /\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]+)\b/gi,
      "[redacted]"
    )
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return cleaned || undefined;
}

function safeCandidates(capture: RoadCandidateCapture) {
  const candidates = capture.candidates;
  if (!candidates || !Array.isArray(candidates.roads) || !Array.isArray(candidates.intersections))
    return undefined;
  if (
    candidates.roads.length > 5 ||
    candidates.intersections.length > 5 ||
    typeof candidates.truncated !== "boolean"
  )
    return undefined;
  const roads = candidates.roads.map((road) => {
    const roadName = name(road?.name);
    if (
      !roadName ||
      !finite(road.distanceMeters) ||
      road.distanceMeters < 0 ||
      road.distanceMeters > MAX_DISTANCE_METERS ||
      !location(road.nearest)
    )
      return undefined;
    return {
      name: roadName,
      distanceMeters: road.distanceMeters,
      nearest: { longitude: road.nearest.longitude, latitude: road.nearest.latitude }
    };
  });
  const intersections = candidates.intersections.map((intersection) => {
    if (
      !Array.isArray(intersection?.roads) ||
      intersection.roads.length !== 2 ||
      intersection.gradeUnverified !== true ||
      !finite(intersection.distanceMeters) ||
      intersection.distanceMeters < 0 ||
      intersection.distanceMeters > MAX_DISTANCE_METERS ||
      !location(intersection.location)
    )
      return undefined;
    const first = name(intersection.roads[0]);
    const second = name(intersection.roads[1]);
    if (!first || !second) return undefined;
    return {
      roads: [first, second] as [string, string],
      distanceMeters: intersection.distanceMeters,
      location: {
        longitude: intersection.location.longitude,
        latitude: intersection.location.latitude
      },
      gradeUnverified: true as const
    };
  });
  if (roads.some((road) => !road) || intersections.some((intersection) => !intersection))
    return undefined;
  return {
    roads: roads
      .filter((road): road is NonNullable<typeof road> => Boolean(road))
      .slice(0, MAX_CANDIDATES),
    intersections: intersections
      .filter((item): item is NonNullable<typeof item> => Boolean(item))
      .slice(0, MAX_CANDIDATES),
    truncated:
      candidates.truncated || roads.length > MAX_CANDIDATES || intersections.length > MAX_CANDIDATES
  };
}

/** Build a compact, explicitly partial snapshot from current-point captures only. */
export function buildReviewReferenceContext(
  mapId: string,
  points: GroundControlPoint[],
  captures: RoadCandidateCapture[]
) {
  let included = 0;
  const entries = points.map((point) => {
    const pointId = redactExportText(point.id);
    const matches = captures.filter(
      (capture) =>
        capture.mapId === mapId &&
        capture.pointId === point.id &&
        capture.longitude === point.modernLocation.longitude &&
        capture.latitude === point.modernLocation.latitude &&
        capture.source === SOURCE &&
        capture.coverage === "loaded-viewport-only" &&
        finite(capture.zoom) &&
        capture.zoom >= 14 &&
        capture.zoom <= 24 &&
        typeof capture.capturedAt === "string" &&
        Number.isFinite(Date.parse(capture.capturedAt))
    );
    const capture = matches.at(-1);
    const candidates = capture && safeCandidates(capture);
    if (!capture || !candidates)
      return { pointId, status: "unavailable" as const, reason: "not-captured" as const };
    if (included >= MAX_CAPTURED_POINTS)
      return { pointId, status: "unavailable" as const, reason: "size-limit" as const };
    included += 1;
    return {
      pointId,
      status: "available" as const,
      capturedAt: new Date(capture.capturedAt).toISOString(),
      zoom: capture.zoom,
      ...candidates
    };
  });
  return {
    version: "1.0" as const,
    source: included ? SOURCE : null,
    sourceUrl: included ? "https://openfreemap.org/" : null,
    coverage: included ? ("loaded-viewport-only" as const) : null,
    attribution: included ? "© OpenStreetMap contributors; OpenMapTiles; OpenFreeMap" : null,
    attributionUrl: included ? "https://www.openstreetmap.org/copyright" : null,
    license: included ? "OpenStreetMap data: ODbL-1.0" : null,
    licenseUrl: included ? "https://opendatacommons.org/licenses/odbl/1-0/" : null,
    crs: "EPSG:4326" as const,
    radiusMeters: MAX_DISTANCE_METERS,
    note: "Partial, unverified candidates from loaded map tiles only; roads or crossings may be missing, split, duplicated or grade-separated. Not evidence of a historical match.",
    points: entries
  };
}
