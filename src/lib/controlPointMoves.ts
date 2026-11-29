import type { GroundControlPoint, HistoricPixel, MapCoordinate } from "../domain/types";

export type ControlPointMove =
  { side: "historic"; position: HistoricPixel } | { side: "modern"; position: MapCoordinate };

/** Move one half of an existing pair without changing its role or other metadata. */
export function moveControlPoint(
  points: GroundControlPoint[],
  id: string,
  move: ControlPointMove
): GroundControlPoint[] {
  if (!points.some((point) => point.id === id)) {
    return points;
  }

  return points.map((point) => {
    if (point.id !== id) {
      return point;
    }
    return move.side === "historic"
      ? { ...point, historicPixel: { ...move.position } }
      : { ...point, modernLocation: { ...move.position } };
  });
}
