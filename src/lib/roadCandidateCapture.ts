import type { GroundControlPoint } from "../domain/types";
import { extractRoadCandidates, type RoadCandidateResult } from "./roadCandidates";

/** A point-specific, partial observation of the already-loaded reference tiles. */
export interface RoadCandidateCapture {
  mapId: string;
  pointId: string;
  longitude: number;
  latitude: number;
  capturedAt: string;
  source: "OpenFreeMap / OpenMapTiles / OpenStreetMap contributors";
  zoom: number;
  coverage: "loaded-viewport-only";
  candidates: RoadCandidateResult;
}

/** Small subset of MapLibre used here, so coverage rules are testable. */
export interface RoadCaptureMap {
  getZoom(): number;
  isStyleLoaded(): boolean | void;
  areTilesLoaded(): boolean;
  isMoving(): boolean;
  getCanvas(): { clientWidth: number; clientHeight: number };
  project(lnglat: [number, number]): { x: number; y: number };
  getStyle(): { layers?: unknown[]; sources?: Record<string, { type?: string }> };
  querySourceFeatures(source: string, options: { sourceLayer: string }): unknown[];
}

const CAPTURE_RADIUS_METERS = 100;
const MAX_SCANNED_FEATURES = 6000;
const MAX_SCANNED_COORDINATES_PER_POINT = 25000;
const MAX_VISIBLE_POINTS = 20;
const MIN_ZOOM = 14;
const ROAD_CLASSES = new Set([
  "motorway",
  "trunk",
  "primary",
  "secondary",
  "tertiary",
  "minor",
  "service",
  "track",
  "path",
  "raceway"
]);

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function lonDelta(lon: number, center: number): number {
  let delta = lon - center;
  if (delta > 180) delta -= 360;
  if (delta < -180) delta += 360;
  return delta;
}

/** Include segments whose bounding box intersects the search area, even if neither end is inside. */
function featureNear(
  feature: unknown,
  lon: number,
  lat: number,
  budget: { remaining: number; truncated: boolean }
): boolean {
  if (!object(feature) || !object(feature.geometry) || !object(feature.properties)) return false;
  if (!ROAD_CLASSES.has(String(feature.properties.class))) return false;
  const geometry = feature.geometry;
  if (!Array.isArray(geometry.coordinates)) return false;
  const lines =
    geometry.type === "LineString"
      ? [geometry.coordinates]
      : geometry.type === "MultiLineString"
        ? geometry.coordinates
        : [];
  const dy = CAPTURE_RADIUS_METERS / 110500;
  const dx = dy / Math.max(0.05, Math.cos((lat * Math.PI) / 180));
  let visited = 0;
  for (const line of lines) {
    if (budget.remaining-- <= 0) {
      budget.truncated = true;
      return false;
    }
    if (!Array.isArray(line)) continue;
    let previous: [number, number] | undefined;
    for (const coordinate of line) {
      // Bound work on malformed or unusually complex untrusted features.
      if (++visited > 10000 || budget.remaining-- <= 0) {
        budget.truncated = true;
        return false;
      }
      if (
        !Array.isArray(coordinate) ||
        typeof coordinate[0] !== "number" ||
        typeof coordinate[1] !== "number" ||
        !Number.isFinite(coordinate[0]) ||
        !Number.isFinite(coordinate[1])
      ) {
        previous = undefined;
        continue;
      }
      const current: [number, number] = [lonDelta(coordinate[0], lon), coordinate[1] - lat];
      if (
        previous &&
        Math.min(previous[0], current[0]) <= dx &&
        Math.max(previous[0], current[0]) >= -dx &&
        Math.min(previous[1], current[1]) <= dy &&
        Math.max(previous[1], current[1]) >= -dy
      )
        return true;
      previous = current;
    }
  }
  return false;
}

/**
 * Observe only the default OSM-derived vector source already loaded by the
 * user. Names are a filtered, tiled label layer, not a complete road network.
 * This function never makes a network request or moves the user's map.
 */
export function captureRoadCandidates(
  map: RoadCaptureMap,
  mapId: string,
  points: GroundControlPoint[],
  isDefaultOpenFreeMap: boolean,
  capturedAt = new Date().toISOString()
): RoadCandidateCapture[] {
  if (
    !isDefaultOpenFreeMap ||
    !mapId ||
    !map.isStyleLoaded() ||
    !map.areTilesLoaded() ||
    map.isMoving() ||
    map.getZoom() < MIN_ZOOM
  )
    return [];
  const style = map.getStyle();
  const sourceId = style.layers
    ?.map((layer) => {
      if (!object(layer) || layer["source-layer"] !== "transportation_name") return undefined;
      return typeof layer.source === "string" && style.sources?.[layer.source]?.type === "vector"
        ? layer.source
        : undefined;
    })
    .find((source): source is string => Boolean(source));
  if (!sourceId) return [];
  const { clientWidth: width, clientHeight: height } = map.getCanvas();
  if (!(width > 0 && height > 0)) return [];
  const visible = points
    .filter((point) => {
      const { longitude: lon, latitude: lat, crs } = point.modernLocation;
      if (
        crs !== "EPSG:4326" ||
        !Number.isFinite(lon) ||
        !Number.isFinite(lat) ||
        Math.abs(lon) > 180 ||
        Math.abs(lat) > 85
      )
        return false;
      const p = map.project([lon, lat]);
      const north = map.project([lon, lat + CAPTURE_RADIUS_METERS / 110500]);
      const east = map.project([
        lon + CAPTURE_RADIUS_METERS / (110500 * Math.cos((lat * Math.PI) / 180)),
        lat
      ]);
      // Full search radius must fit on screen to avoid treating unloaded areas as empty.
      const radius = Math.max(
        Math.hypot(north.x - p.x, north.y - p.y),
        Math.hypot(east.x - p.x, east.y - p.y)
      );
      return (
        Number.isFinite(radius) &&
        p.x >= radius &&
        p.y >= radius &&
        p.x <= width - radius &&
        p.y <= height - radius
      );
    })
    .slice(0, MAX_VISIBLE_POINTS);
  if (!visible.length) return [];
  let features: unknown[];
  try {
    features = map.querySourceFeatures(sourceId, { sourceLayer: "transportation_name" });
  } catch {
    return [];
  }
  if (!Array.isArray(features)) return [];
  const scanned = features.slice(0, MAX_SCANNED_FEATURES);
  return visible.map((point) => {
    const { longitude, latitude } = point.modernLocation;
    const budget = { remaining: MAX_SCANNED_COORDINATES_PER_POINT, truncated: false };
    const nearby: unknown[] = [];
    for (const feature of scanned) {
      if (budget.remaining <= 0) {
        budget.truncated = true;
        break;
      }
      if (featureNear(feature, longitude, latitude, budget)) nearby.push(feature);
    }
    const candidates = extractRoadCandidates({ longitude, latitude }, nearby);
    if (scanned.length !== features.length || budget.truncated) candidates.truncated = true;
    return {
      mapId,
      pointId: point.id,
      longitude,
      latitude,
      capturedAt,
      source: "OpenFreeMap / OpenMapTiles / OpenStreetMap contributors",
      zoom: Math.round(map.getZoom() * 100) / 100,
      coverage: "loaded-viewport-only",
      candidates
    };
  });
}
