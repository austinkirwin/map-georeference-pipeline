import type { GroundControlPoint } from "../domain/types";

/** Number fit and check points independently, retaining numbers for disabled points. */
export function controlPointNumbers(points: GroundControlPoint[]): Map<string, number> {
  const counts = { fit: 0, check: 0 };
  const numbers = new Map<string, number>();
  for (const point of points) {
    counts[point.role] += 1;
    numbers.set(point.id, counts[point.role]);
  }
  return numbers;
}
