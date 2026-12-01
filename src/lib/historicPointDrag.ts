import type { HistoricPixel } from "../domain/types";

/** Release capture safely when cancelling or finishing a drag. */
export function releaseHistoricMarkerCapture(
  target: Pick<HTMLElement, "hasPointerCapture" | "releasePointerCapture">,
  pointerId: number
) {
  if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
}

/** Translate a pointer movement into source pixels without shifting the initial grab point. */
export function historicPixelAfterDrag(
  initial: HistoricPixel,
  movement: { x: number; y: number },
  displayed: { width: number; height: number },
  image: { width: number; height: number }
): HistoricPixel | undefined {
  if (
    ![
      initial.x,
      initial.y,
      movement.x,
      movement.y,
      displayed.width,
      displayed.height,
      image.width,
      image.height
    ].every(Number.isFinite) ||
    displayed.width <= 0 ||
    displayed.height <= 0 ||
    image.width <= 0 ||
    image.height <= 0
  ) {
    return undefined;
  }
  const x = initial.x + (movement.x / displayed.width) * image.width;
  const y = initial.y + (movement.y / displayed.height) * image.height;
  if (x < 0 || x > image.width || y < 0 || y > image.height) return undefined;
  return { x: Math.round(x), y: Math.round(y) };
}
