import { describe, expect, it } from "vitest";
import { applyAffineTransform, fromWebMercator, type AffineTransform } from "./georeference";
import { historicPixelFromMapCoordinate } from "./inverseAffine";

describe("overlay suggestion pin positioning", () => {
  const firstFit: AffineTransform = {
    parameters: [2, 0.1, -9_636_000, 0.2, -2, 5_300_000]
  };
  const revisedFit: AffineTransform = {
    parameters: [2.1, -0.05, -9_636_100, 0.1, -1.9, 5_300_100]
  };

  it("stores a click in native pixels and reprojects the same pixel after the fit changes", () => {
    const sourcePixel = { x: 1245, y: 2532 };
    const clickedLocation = fromWebMercator(applyAffineTransform(firstFit, sourcePixel));
    const saved = historicPixelFromMapCoordinate(firstFit, clickedLocation, 4000, 3000);
    expect(saved.ok).toBe(true);
    if (!saved.ok) throw new Error("Expected valid image position");
    expect(saved.pixel.x).toBeCloseTo(sourcePixel.x, 5);
    expect(saved.pixel.y).toBeCloseTo(sourcePixel.y, 5);
    const revisedLocation = fromWebMercator(applyAffineTransform(revisedFit, saved.pixel));
    expect(revisedLocation.longitude).not.toBeCloseTo(clickedLocation.longitude, 5);
    const restored = historicPixelFromMapCoordinate(revisedFit, revisedLocation, 4000, 3000);
    expect(restored.ok).toBe(true);
    if (restored.ok) {
      expect(restored.pixel.x).toBeCloseTo(sourcePixel.x, 5);
      expect(restored.pixel.y).toBeCloseTo(sourcePixel.y, 5);
    }
  });

  it("rejects a location outside the historic image instead of storing a misleading pin", () => {
    const outside = fromWebMercator(applyAffineTransform(firstFit, { x: 4001, y: 100 }));
    expect(historicPixelFromMapCoordinate(firstFit, outside, 4000, 3000)).toEqual({
      ok: false,
      reason: "outside-image"
    });
  });
});
