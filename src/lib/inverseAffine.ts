import type { HistoricPixel, MapCoordinate } from "../domain/types";
import { toWebMercator, type AffineTransform } from "./georeference";

const MAX_MERCATOR_LATITUDE = 85.0511287798;
// Projecting to longitude/latitude and back can place an exact sheet edge a
// few floating-point units outside the image. This is a numerical tolerance,
// not permission to move a point beyond the scan.
const PIXEL_EDGE_TOLERANCE = 1e-5;

export type InverseAffineResult =
  | { ok: true; pixel: HistoricPixel }
  | {
      ok: false;
      reason: "invalid-location" | "invalid-transform" | "invalid-dimensions" | "outside-image";
    };

/**
 * Invert an EPSG:3857 pixel-to-map affine for a selected EPSG:4326 location.
 * Returns native image-pixel coordinates without rounding. Values within a
 * tiny numerical tolerance of an edge are snapped to that edge.
 * Singular/ill-conditioned transforms and out-of-image drops are rejected.
 */
export function historicPixelFromMapCoordinate(
  transform: AffineTransform | undefined,
  location: MapCoordinate,
  imageWidth: number,
  imageHeight: number
): InverseAffineResult {
  if (
    !Number.isFinite(imageWidth) ||
    !Number.isFinite(imageHeight) ||
    imageWidth <= 0 ||
    imageHeight <= 0
  ) {
    return { ok: false, reason: "invalid-dimensions" };
  }
  if (
    location.crs !== "EPSG:4326" ||
    !Number.isFinite(location.longitude) ||
    !Number.isFinite(location.latitude) ||
    Math.abs(location.longitude) > 180 ||
    Math.abs(location.latitude) > MAX_MERCATOR_LATITUDE
  ) {
    return { ok: false, reason: "invalid-location" };
  }
  if (!transform || !transform.parameters.every(Number.isFinite)) {
    return { ok: false, reason: "invalid-transform" };
  }

  const [a, b, c, d, e, f] = transform.parameters;
  const determinant = a * e - b * d;
  const xAxisScale = Math.hypot(a, d);
  const yAxisScale = Math.hypot(b, e);
  const axisScale = xAxisScale * yAxisScale;
  const maxAxisScale = Math.max(xAxisScale, yAxisScale);
  const squaredMaxAxisScale = maxAxisScale * maxAxisScale;
  if (
    !Number.isFinite(determinant) ||
    !Number.isFinite(axisScale) ||
    !Number.isFinite(squaredMaxAxisScale) ||
    axisScale === 0 ||
    Math.abs(determinant) <= axisScale * 1e-10 ||
    Math.abs(determinant) <= squaredMaxAxisScale * 1e-12
  ) {
    return { ok: false, reason: "invalid-transform" };
  }

  const projected = toWebMercator(location);
  const dx = projected.x - c;
  const dy = projected.y - f;
  const pixel = {
    x: (e * dx - b * dy) / determinant,
    y: (a * dy - d * dx) / determinant
  };
  if (!Number.isFinite(pixel.x) || !Number.isFinite(pixel.y)) {
    return { ok: false, reason: "invalid-transform" };
  }
  if (
    pixel.x < -PIXEL_EDGE_TOLERANCE ||
    pixel.x > imageWidth + PIXEL_EDGE_TOLERANCE ||
    pixel.y < -PIXEL_EDGE_TOLERANCE ||
    pixel.y > imageHeight + PIXEL_EDGE_TOLERANCE
  ) {
    return { ok: false, reason: "outside-image" };
  }
  return {
    ok: true,
    pixel: {
      x: Math.min(imageWidth, Math.max(0, pixel.x)),
      y: Math.min(imageHeight, Math.max(0, pixel.y))
    }
  };
}
