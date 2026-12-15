import type { HistoricPixel } from "../domain/types";

/** Convert viewport coordinates to native scan pixels, regardless of pan or zoom. */
export function historicPixelAtCursor(
  cursor: { x: number; y: number },
  bounds: { left: number; top: number; width: number; height: number },
  image: { width: number; height: number }
): HistoricPixel | undefined {
  if (bounds.width <= 0 || bounds.height <= 0 || image.width <= 0 || image.height <= 0) {
    return undefined;
  }
  const x = (cursor.x - bounds.left) / bounds.width;
  const y = (cursor.y - bounds.top) / bounds.height;
  if (x < 0 || x > 1 || y < 0 || y > 1) return undefined;
  return { x: Math.round(x * image.width), y: Math.round(y * image.height) };
}
