import type { ControlPointRole, GroundControlPoint, HistoricPixel } from "../domain/types";
import {
  applyAffineTransform,
  fromWebMercator,
  toWebMercator,
  type AffineTransform,
  type ProjectedCoordinate
} from "./georeference";

const MAX_MERCATOR_METERS = 20_037_508.342789244;
const MAX_MERCATOR_LATITUDE = 85.0511287798;

export interface ResidualVector {
  id: string;
  label: string;
  role: ControlPointRole;
  /** Where the current fit places the selected historic pixel, longitude/latitude. */
  predicted: [number, number];
  /** The independently selected modern coordinate, longitude/latitude. */
  observed: [number, number];
  /** Observed minus predicted in EPSG:3857 projected metres (not ground metres). */
  dxProjectedMeters: number;
  dyProjectedMeters: number;
  residualProjectedMeters: number;
}

export interface ResidualVectorResult {
  vectors: ResidualVector[];
  /** Enabled points that could not be represented safely, for explicit UI disclosure. */
  invalidPointIds: string[];
}

/**
 * Compare the current fit's predicted location with each enabled modern pick.
 * Check points remain independent: this helper does not fit or modify any data.
 */
export function calculateResidualVectors(
  transform: AffineTransform | undefined,
  points: GroundControlPoint[],
  project?: (pixel: HistoricPixel) => ProjectedCoordinate | undefined
): ResidualVectorResult {
  const result: ResidualVectorResult = { vectors: [], invalidPointIds: [] };
  if (!transform && !project) return result;

  for (const point of points) {
    if (!point.enabled) continue;
    const { x, y } = point.historicPixel;
    const { longitude, latitude, crs } = point.modernLocation;
    if (
      (transform && !transform.parameters.every(Number.isFinite)) ||
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(longitude) ||
      !Number.isFinite(latitude) ||
      longitude < -180 ||
      longitude > 180 ||
      Math.abs(latitude) > MAX_MERCATOR_LATITUDE ||
      crs !== "EPSG:4326"
    ) {
      result.invalidPointIds.push(point.id);
      continue;
    }

    const predictedProjected = project
      ? project({ x, y })
      : applyAffineTransform(transform!, { x, y });
    if (
      !predictedProjected ||
      !Number.isFinite(predictedProjected.x) ||
      !Number.isFinite(predictedProjected.y) ||
      Math.abs(predictedProjected.x) > MAX_MERCATOR_METERS ||
      Math.abs(predictedProjected.y) > MAX_MERCATOR_METERS
    ) {
      result.invalidPointIds.push(point.id);
      continue;
    }

    const predicted = fromWebMercator(predictedProjected);
    // Avoid rendering a misleading world-spanning line at the antimeridian.
    if (Math.abs(predicted.longitude - longitude) > 180) {
      result.invalidPointIds.push(point.id);
      continue;
    }
    const observedProjected = toWebMercator(point.modernLocation);
    const dx = observedProjected.x - predictedProjected.x;
    const dy = observedProjected.y - predictedProjected.y;
    result.vectors.push({
      id: point.id,
      label: point.label,
      role: point.role,
      predicted: [predicted.longitude, predicted.latitude],
      observed: [longitude, latitude],
      dxProjectedMeters: dx,
      dyProjectedMeters: dy,
      residualProjectedMeters: Math.hypot(dx, dy)
    });
  }
  return result;
}
