import { describe, expect, it } from "vitest";
import { historicPixelAfterDrag } from "./historicPointDrag";
import {
  inverseRotateMovement,
  rotatedImagePixel,
  type HistoricRotation
} from "./historicRotation";

describe("historic image rotation", () => {
  const image = { width: 4000, height: 2000 };

  it.each([
    [0, { x: 0, y: 0 }, { x: 4000, y: 2000 }],
    [90, { x: 0, y: 2000 }, { x: 4000, y: 0 }],
    [180, { x: 4000, y: 2000 }, { x: 0, y: 0 }],
    [270, { x: 4000, y: 0 }, { x: 0, y: 2000 }]
  ] as const)("maps the displayed corners back to source pixels at %s°", (angle, first, last) => {
    const bounds = { left: 100, top: 50, width: 600, height: 300 };
    expect(rotatedImagePixel({ x: 100, y: 50 }, bounds, image, angle)).toEqual(first);
    expect(rotatedImagePixel({ x: 700, y: 350 }, bounds, image, angle)).toEqual(last);
  });

  it("handles a zoomed, panned scan and non-central positions", () => {
    const bounds = { left: -100, top: -200, width: 400, height: 800 };
    expect(rotatedImagePixel({ x: 0, y: 0 }, bounds, image, 90)).toEqual({ x: 1000, y: 1500 });
    expect(rotatedImagePixel({ x: 0, y: 0 }, bounds, image, 270)).toEqual({ x: 3000, y: 500 });
  });

  it("rejects points outside the image and invalid geometry", () => {
    const bounds = { left: 100, top: 50, width: 600, height: 300 };
    expect(rotatedImagePixel({ x: 99, y: 51 }, bounds, image, 90)).toBeUndefined();
    expect(
      rotatedImagePixel({ x: 150, y: 51 }, { ...bounds, height: 0 }, image, 0)
    ).toBeUndefined();
    expect(rotatedImagePixel({ x: NaN, y: 51 }, bounds, image, 180)).toBeUndefined();
  });

  it.each([
    [0, { x: 20, y: -10 }],
    [90, { x: -10, y: -20 }],
    [180, { x: -20, y: 10 }],
    [270, { x: 10, y: 20 }]
  ] as const)("inverse-rotates a marker drag at %s°", (angle, expected) => {
    expect(inverseRotateMovement({ x: 20, y: -10 }, angle as HistoricRotation)).toEqual(expected);
  });

  it("preserves source-pixel drag scaling after a quarter turn", () => {
    const sourceAxesDelta = inverseRotateMovement({ x: 20, y: -10 }, 90);
    expect(
      historicPixelAfterDrag(
        { x: 1200, y: 500 },
        sourceAxesDelta,
        { width: 2000, height: 1000 },
        image
      )
    ).toEqual({ x: 1180, y: 460 });
  });
});
