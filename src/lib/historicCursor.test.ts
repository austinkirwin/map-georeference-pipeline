import { describe, expect, it } from "vitest";
import { historicPixelAtCursor } from "./historicCursor";

describe("historicPixelAtCursor", () => {
  const image = { width: 4090, height: 3790 };

  it("returns native pixels in the displayed scan", () => {
    expect(
      historicPixelAtCursor(
        { x: 300, y: 250 },
        { left: 100, top: 50, width: 400, height: 400 },
        image
      )
    ).toEqual({ x: 2045, y: 1895 });
  });

  it("accounts for a zoomed, panned image with bounds outside the viewport", () => {
    expect(
      historicPixelAtCursor(
        { x: 150, y: 200 },
        { left: -250, top: -200, width: 800, height: 800 },
        image
      )
    ).toEqual({ x: 2045, y: 1895 });
  });

  it("does not report pixels outside the image or for an unloaded image", () => {
    expect(
      historicPixelAtCursor(
        { x: 99, y: 50 },
        { left: 100, top: 50, width: 400, height: 400 },
        image
      )
    ).toBeUndefined();
    expect(
      historicPixelAtCursor({ x: 100, y: 50 }, { left: 100, top: 50, width: 0, height: 0 }, image)
    ).toBeUndefined();
  });
});
