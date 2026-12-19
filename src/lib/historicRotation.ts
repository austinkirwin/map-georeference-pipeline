import type { HistoricPixel } from "../domain/types";

export type HistoricRotation = 0 | 90 | 180 | 270;

/** Convert a screen point in a quarter-turned image back to the original scan's pixels. */
export function rotatedImagePixel(
  point: { x: number; y: number },
  bounds: { left: number; top: number; width: number; height: number },
  image: { width: number; height: number },
  angle: HistoricRotation
): HistoricPixel | undefined {
  if (
    ![
      point.x,
      point.y,
      bounds.left,
      bounds.top,
      bounds.width,
      bounds.height,
      image.width,
      image.height
    ].every(Number.isFinite) ||
    bounds.width <= 0 ||
    bounds.height <= 0 ||
    image.width <= 0 ||
    image.height <= 0
  ) {
    return undefined;
  }

  const u = (point.x - bounds.left) / bounds.width;
  const v = (point.y - bounds.top) / bounds.height;
  if (u < 0 || u > 1 || v < 0 || v > 1) return undefined;

  let x: number;
  let y: number;
  switch (angle) {
    case 0:
      x = u;
      y = v;
      break;
    case 90:
      x = v;
      y = 1 - u;
      break;
    case 180:
      x = 1 - u;
      y = 1 - v;
      break;
    case 270:
      x = 1 - v;
      y = u;
      break;
  }
  return { x: Math.round(x * image.width), y: Math.round(y * image.height) };
}

/** Convert a screen drag into movement along the unrotated image axes. */
export function inverseRotateMovement(
  movement: { x: number; y: number },
  angle: HistoricRotation
): { x: number; y: number } {
  switch (angle) {
    case 0:
      return { ...movement };
    case 90:
      return { x: movement.y, y: -movement.x };
    case 180:
      return { x: -movement.x, y: -movement.y };
    case 270:
      return { x: -movement.y, y: movement.x };
  }
}
