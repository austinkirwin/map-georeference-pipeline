import type { GroundControlPoint, MapCoordinate } from "../domain/types";
import type { ControlPointMove } from "./controlPointMoves";
import type { AffineTransform } from "./georeference";
import { historicPixelFromMapCoordinate } from "./inverseAffine";

export interface ComparisonPointDropInput {
  points: GroundControlPoint[];
  id: string;
  side: "historic" | "modern";
  location: MapCoordinate;
  currentTransform?: AffineTransform;
  transformAtStart?: AffineTransform;
  width: number;
  height: number;
  /** Set when the current view, map state or a pending point edit forbids dragging. */
  blocked: boolean;
}

export type ComparisonPointDropResult =
  | { ok: true; point: GroundControlPoint; move: ControlPointMove }
  | {
      ok: false;
      reason:
        | "blocked"
        | "missing-point"
        | "stale-fit"
        | "invalid-location"
        | "outside-image"
        | "invalid-transform"
        | "invalid-dimensions";
    };

/** Validate a comparison-map drop without modifying any point or fitting data. */
export function resolveComparisonPointDrop({
  points,
  id,
  side,
  location,
  currentTransform,
  transformAtStart,
  width,
  height,
  blocked
}: ComparisonPointDropInput): ComparisonPointDropResult {
  if (blocked) return { ok: false, reason: "blocked" };
  const point = points.find((candidate) => candidate.id === id && candidate.enabled);
  if (!point) return { ok: false, reason: "missing-point" };
  if (
    !currentTransform ||
    !transformAtStart ||
    !currentTransform.parameters.every(
      (value, index) => value === transformAtStart.parameters[index]
    )
  ) {
    return { ok: false, reason: "stale-fit" };
  }
  if (!currentTransform.parameters.every(Number.isFinite)) {
    return { ok: false, reason: "invalid-transform" };
  }
  if (
    location.crs !== "EPSG:4326" ||
    !Number.isFinite(location.longitude) ||
    !Number.isFinite(location.latitude) ||
    Math.abs(location.latitude) > 85.0511287798
  ) {
    return { ok: false, reason: "invalid-location" };
  }
  // MapLibre may report longitude outside [-180, 180] for a wrapped world.
  const normalizedLocation: MapCoordinate = {
    ...location,
    longitude: ((((location.longitude + 180) % 360) + 360) % 360) - 180
  };
  if (side === "modern") {
    return { ok: true, point, move: { side, position: normalizedLocation } };
  }
  const result = historicPixelFromMapCoordinate(
    transformAtStart,
    normalizedLocation,
    width,
    height
  );
  if (!result.ok) return result;
  return { ok: true, point, move: { side, position: result.pixel } };
}
