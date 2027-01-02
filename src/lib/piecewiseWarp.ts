import type { GroundControlPoint, HistoricPixel } from "../domain/types";
import { toWebMercator, type ProjectedCoordinate } from "./georeference";
import type { PiecewiseWarp } from "./piecewiseWarpValidation.mjs";

export { validatePiecewiseWarp, validateWarpPointProvenance } from "./piecewiseWarpValidation.mjs";
export type { PiecewiseWarp, PiecewiseWarpVertex } from "./piecewiseWarpValidation.mjs";

const INSIDE_TOLERANCE = 1e-10;

function weights(
  point: { x: number; y: number },
  a: { x: number; y: number },
  b: { x: number; y: number },
  c: { x: number; y: number }
): [number, number, number] | undefined {
  const determinant = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
  if (!Number.isFinite(determinant) || determinant === 0) return undefined;
  const first = ((b.y - c.y) * (point.x - c.x) + (c.x - b.x) * (point.y - c.y)) / determinant;
  const second = ((c.y - a.y) * (point.x - c.x) + (a.x - c.x) * (point.y - c.y)) / determinant;
  const third = 1 - first - second;
  return [first, second, third].every(
    (n) => Number.isFinite(n) && n >= -INSIDE_TOLERANCE && n <= 1 + INSIDE_TOLERANCE
  )
    ? [first, second, third]
    : undefined;
}

function interpolate(
  warp: PiecewiseWarp,
  point: { x: number; y: number },
  input: "historicPixel" | "projected",
  output: "historicPixel" | "projected"
): { x: number; y: number } | undefined {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return undefined;
  for (const triangle of warp.triangles) {
    const [a, b, c] = triangle.map((id) => warp.vertices[id]);
    const w = weights(point, a[input], b[input], c[input]);
    if (!w) continue;
    return {
      x: w[0] * a[output].x + w[1] * b[output].x + w[2] * c[output].x,
      y: w[0] * a[output].y + w[1] * b[output].y + w[2] * c[output].y
    };
  }
  return undefined;
}

/** Project a source pixel; outside the validated sheet no value is extrapolated. */
export function applyPiecewiseWarp(
  warp: PiecewiseWarp,
  pixel: HistoricPixel
): ProjectedCoordinate | undefined {
  if (pixel.x < 0 || pixel.y < 0 || pixel.x > warp.widthPx || pixel.y > warp.heightPx)
    return undefined;
  return interpolate(warp, pixel, "historicPixel", "projected");
}

/** Invert inside the mesh only; shared-edge results are continuous and deterministic. */
export function inversePiecewiseWarp(
  warp: PiecewiseWarp,
  projected: ProjectedCoordinate
): HistoricPixel | undefined {
  return interpolate(warp, projected, "projected", "historicPixel");
}

export interface PiecewiseWarpAnalysis {
  residualMetersByPointId: Record<string, number>;
  residualVectorsByPointId: Record<string, { east: number; north: number }>;
  fitRmseMeters?: number;
  checkRmseMeters?: number;
  outsidePointIds: string[];
  warnings: string[];
}

/** Check enabled points independently; check points are never fitted by this function. */
export function analyzePiecewiseWarp(
  warp: PiecewiseWarp,
  points: GroundControlPoint[]
): PiecewiseWarpAnalysis {
  const residualMetersByPointId: Record<string, number> = {};
  const residualVectorsByPointId: Record<string, { east: number; north: number }> = {};
  const fit: number[] = [];
  const check: number[] = [];
  const outsidePointIds: string[] = [];
  for (const point of points.filter((item) => item.enabled)) {
    const predicted = applyPiecewiseWarp(warp, point.historicPixel);
    if (!predicted) {
      outsidePointIds.push(point.id);
      continue;
    }
    const selected = toWebMercator(point.modernLocation);
    const east = selected.x - predicted.x;
    const north = selected.y - predicted.y;
    const residual = Math.hypot(east, north);
    residualVectorsByPointId[point.id] = { east, north };
    residualMetersByPointId[point.id] = residual;
    if (point.role === "check") check.push(residual);
    else if (warp.fitPointIds.includes(point.id)) fit.push(residual);
  }
  const rms = (values: number[]) =>
    values.length
      ? Math.sqrt(values.reduce((sum, n) => sum + n * n, 0) / values.length)
      : undefined;
  const warnings = ["Piecewise warp is a provisional draft; inspect distortion between landmarks."];
  if (
    points.some(
      (point) => point.enabled && point.role === "fit" && !warp.fitPointIds.includes(point.id)
    )
  )
    warnings.push(
      "Some enabled fit points were not used to build the warp; their residuals are not included in fit RMSE."
    );
  if (!check.length) warnings.push("No enabled independent check points were evaluated.");
  if (outsidePointIds.length)
    warnings.push("Some points are outside the image or mesh and were not evaluated.");
  return {
    residualMetersByPointId,
    residualVectorsByPointId,
    fitRmseMeters: rms(fit),
    checkRmseMeters: rms(check),
    outsidePointIds,
    warnings
  };
}
