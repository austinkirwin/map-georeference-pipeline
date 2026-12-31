import type { GroundControlPoint, HistoricPixel } from "../domain/types";
import type { RevisionFinding } from "./reviewRevision";
import type { HistoricRotation } from "./historicRotation";

/** Resolve against the current point, not a stale copy of its location. */
export function findingHistoricPixel(
  finding: RevisionFinding,
  points: GroundControlPoint[]
): HistoricPixel | undefined {
  const target = finding.target;
  if (target.kind === "map") return undefined;
  const pixel =
    target.kind === "pixel"
      ? target.historicPixel
      : points.find((point) => point.id === target.pointId)?.historicPixel;
  if (!pixel || !Number.isFinite(pixel.x) || !Number.isFinite(pixel.y)) return undefined;
  return pixel;
}

/** Position within the rotated, visible image; out-of-sheet findings have no marker. */
export function findingViewportFraction(
  pixel: HistoricPixel,
  width: number,
  height: number,
  rotation: HistoricRotation
): { x: number; y: number } | undefined {
  if (
    ![pixel.x, pixel.y, width, height].every(Number.isFinite) ||
    width <= 0 ||
    height <= 0 ||
    pixel.x < 0 ||
    pixel.x > width ||
    pixel.y < 0 ||
    pixel.y > height
  )
    return undefined;
  const x = pixel.x / width;
  const y = pixel.y / height;
  switch (rotation) {
    case 0:
      return { x, y };
    case 90:
      return { x: 1 - y, y: x };
    case 180:
      return { x: 1 - x, y: 1 - y };
    case 270:
      return { x: y, y: 1 - x };
  }
}
