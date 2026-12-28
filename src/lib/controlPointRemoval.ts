import type { GroundControlPoint } from "../domain/types";

/** One point record contains both the historic and modern sides of a pair. */
export interface RemovedControlPoint {
  point: GroundControlPoint;
  index: number;
}

/** Remove exactly the selected pair, retaining the original record for undo. */
export function removeControlPoint(
  points: GroundControlPoint[],
  id: string
): { points: GroundControlPoint[]; removed?: RemovedControlPoint } {
  const index = points.findIndex((point) => point.id === id);
  if (index < 0) return { points };
  return {
    points: [...points.slice(0, index), ...points.slice(index + 1)],
    removed: { point: points[index], index }
  };
}

/** Restore a removed pair without overwriting a later point with the same ID. */
export function restoreControlPoint(
  points: GroundControlPoint[],
  removed: RemovedControlPoint
): GroundControlPoint[] {
  if (points.some((point) => point.id === removed.point.id)) return points;
  const index = Math.max(0, Math.min(points.length, removed.index));
  return [...points.slice(0, index), removed.point, ...points.slice(index)];
}
