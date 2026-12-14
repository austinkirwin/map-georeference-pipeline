/** Nearby modern references from already-loaded vector features, not verified landmarks. */
export interface RoadCandidate {
  name: string;
  distanceMeters: number;
  nearest: { longitude: number; latitude: number };
}

export interface IntersectionCandidate {
  roads: [string, string];
  distanceMeters: number;
  location: { longitude: number; latitude: number };
  /** Geometric crossings cannot establish whether roads meet at grade. */
  gradeUnverified: true;
}

export interface RoadCandidateResult {
  roads: RoadCandidate[];
  intersections: IntersectionCandidate[];
  truncated: boolean;
}

interface LocalPoint {
  x: number;
  y: number;
}
interface Segment {
  a: LocalPoint;
  b: LocalPoint;
  key: string;
  name: string;
  level?: number;
  structure?: string;
}

const MAX_FEATURES = 300;
const MAX_SEGMENTS = 2000;
const MAX_COORDINATES = 20000;
const MAX_OUTPUT = 5;
const RADIUS_METERS = 100;
const EARTH_RADIUS_METERS = 6371008.8;
const RAD = Math.PI / 180;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function label(value: unknown): string {
  if (typeof value !== "string") return "";
  return (
    value
      // eslint-disable-next-line no-control-regex -- strip control and bidirectional formatting from untrusted tile text.
      .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ")
      .replace(/\b(?:https?|blob|file|data):\S+/gi, "[link omitted]")
      .replace(
        /\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]+)\b/g,
        "[redacted]"
      )
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80)
  );
}

function coordinate(value: unknown): [number, number] | undefined {
  if (!Array.isArray(value) || value.length < 2) return;
  const [longitude, latitude] = value;
  if (
    typeof longitude !== "number" ||
    typeof latitude !== "number" ||
    !Number.isFinite(longitude) ||
    !Number.isFinite(latitude) ||
    Math.abs(longitude) > 180 ||
    Math.abs(latitude) > 85.0511287798
  )
    return;
  return [longitude, latitude];
}

function closest(a: LocalPoint, b: LocalPoint): LocalPoint {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const divisor = dx * dx + dy * dy;
  const t = divisor === 0 ? 0 : Math.max(0, Math.min(1, -(a.x * dx + a.y * dy) / divisor));
  return { x: a.x + t * dx, y: a.y + t * dy };
}

function crossing(first: Segment, second: Segment): LocalPoint | undefined {
  const dx = first.b.x - first.a.x,
    dy = first.b.y - first.a.y;
  const ex = second.b.x - second.a.x,
    ey = second.b.y - second.a.y;
  const denominator = dx * ey - dy * ex;
  if (Math.abs(denominator) < 1e-8) return;
  const ax = second.a.x - first.a.x,
    ay = second.a.y - first.a.y;
  const t = (ax * ey - ay * ex) / denominator;
  const u = (ax * dy - ay * dx) / denominator;
  if (t < 0 || t > 1 || u < 0 || u > 1) return;
  return { x: first.a.x + t * dx, y: first.a.y + t * dy };
}

/**
 * Extract approximate nearby roads and geometric crossings. Features must
 * already be selected from a road layer; no fetching or geocoding is done.
 * Crossings are suggestions only: tile geometry does not establish topology
 * or a historical match. Results can omit features due to tile/zoom limits.
 */
export function extractRoadCandidates(
  point: { longitude: number; latitude: number },
  features: unknown[]
): RoadCandidateResult {
  const result: RoadCandidateResult = { roads: [], intersections: [], truncated: false };
  if (!coordinate([point?.longitude, point?.latitude]) || !Array.isArray(features)) return result;
  const xScale = EARTH_RADIUS_METERS * RAD * Math.cos(point.latitude * RAD);
  const yScale = EARTH_RADIUS_METERS * RAD;
  const local = ([lon, lat]: [number, number]): LocalPoint => {
    let delta = lon - point.longitude;
    if (delta > 180) delta -= 360;
    if (delta < -180) delta += 360;
    return { x: delta * xScale, y: (lat - point.latitude) * yScale };
  };
  const geographic = (p: LocalPoint) => ({
    longitude: Math.round((((point.longitude + p.x / xScale + 540) % 360) - 180) * 1e7) / 1e7,
    latitude: Math.round((point.latitude + p.y / yScale) * 1e7) / 1e7
  });
  const segments: Segment[] = [];
  const nearestByKey = new Map<string, RoadCandidate>();
  const selected = features.slice(0, MAX_FEATURES);
  result.truncated = features.length > selected.length;
  let examinedCoordinates = 0;

  featureLoop: for (let featureIndex = 0; featureIndex < selected.length; featureIndex++) {
    const feature = selected[featureIndex];
    if (!record(feature) || !record(feature.geometry) || !record(feature.properties)) continue;
    const { geometry, properties } = feature;
    if (!Array.isArray(geometry.coordinates)) continue;
    const lines =
      geometry.type === "LineString"
        ? [geometry.coordinates]
        : geometry.type === "MultiLineString"
          ? geometry.coordinates
          : [];
    const name =
      label(properties.name) ||
      label(properties.name_en) ||
      label(properties["name:en"]) ||
      label(properties.ref);
    // Unnamed ways may be fragments of one road; do not infer their intersections.
    const key = name ? name.toLocaleLowerCase("en-US") : `unnamed:${featureIndex}`;
    const levelRaw = properties.layer;
    const level =
      typeof levelRaw === "number" && Number.isFinite(levelRaw)
        ? levelRaw
        : typeof levelRaw === "string" && /^-?\d{1,2}$/.test(levelRaw)
          ? Number(levelRaw)
          : undefined;
    const structure = label(properties.brunnel).toLowerCase();
    for (const line of lines) {
      if (!Array.isArray(line)) continue;
      let previous: [number, number] | undefined;
      for (const value of line) {
        if (++examinedCoordinates > MAX_COORDINATES) {
          result.truncated = true;
          break featureLoop;
        }
        const next = coordinate(value);
        if (previous && next) {
          if (segments.length >= MAX_SEGMENTS) {
            result.truncated = true;
            break featureLoop;
          }
          const a = local(previous),
            b = local(next);
          // Relative wrapping makes a dateline segment look world-spanning
          // when the query point is far away. Never project it through the
          // query point: the shortest arc lies across the antimeridian.
          if (Math.abs(a.x - b.x) > 180 * xScale) {
            previous = next;
            continue;
          }
          const nearest = closest(a, b);
          const distance = Math.hypot(nearest.x, nearest.y);
          if (distance <= RADIUS_METERS) {
            segments.push({ a, b, key, name, level, structure });
            const candidate = {
              name: name || "Unnamed road",
              distanceMeters: Math.round(distance * 10) / 10,
              nearest: geographic(nearest)
            };
            const existing = nearestByKey.get(key);
            if (!existing || candidate.distanceMeters < existing.distanceMeters)
              nearestByKey.set(key, candidate);
          }
        }
        previous = next;
      }
    }
  }

  const roads = [...nearestByKey.values()].sort(
    (a, b) => a.distanceMeters - b.distanceMeters || a.name.localeCompare(b.name)
  );
  if (roads.length > MAX_OUTPUT) result.truncated = true;
  result.roads = roads.slice(0, MAX_OUTPUT);
  const found = new Map<string, IntersectionCandidate>();
  for (let i = 0; i < segments.length; i++) {
    for (let j = i + 1; j < segments.length; j++) {
      const a = segments[i],
        b = segments[j];
      if (
        !a.name ||
        !b.name ||
        a.key === b.key ||
        (a.level !== undefined && b.level !== undefined && a.level !== b.level) ||
        (a.structure && b.structure && a.structure !== b.structure)
      )
        continue;
      const p = crossing(a, b);
      if (!p) continue;
      const distance = Math.hypot(p.x, p.y);
      if (distance > RADIUS_METERS) continue;
      const names = [a.name, b.name].sort((x, y) => x.localeCompare(y)) as [string, string];
      const location = geographic(p);
      const key = `${names[0]}|${names[1]}|${Math.round(p.x)}|${Math.round(p.y)}`;
      found.set(key, {
        roads: names,
        distanceMeters: Math.round(distance * 10) / 10,
        location,
        gradeUnverified: true
      });
    }
  }
  const intersections = [...found.values()].sort(
    (a, b) =>
      a.distanceMeters - b.distanceMeters || a.roads.join(" ").localeCompare(b.roads.join(" "))
  );
  if (intersections.length > MAX_OUTPUT) result.truncated = true;
  result.intersections = intersections.slice(0, MAX_OUTPUT);
  return result;
}
