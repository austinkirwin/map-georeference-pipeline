import type { GroundControlPoint, HistoricPixel } from "../domain/types";
import type { RevisionFinding } from "./reviewRevision";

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
