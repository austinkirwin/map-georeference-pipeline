import { describe, expect, it } from "vitest";
import { applyAffineTransform, fromWebMercator, toWebMercator } from "./georeference";
import type { AffineTransform } from "./georeference";
import { mapCoordinateLookup } from "./mapCoordinateLookup";

const origin = toWebMercator({ latitude: 42.9, longitude: -85.6, crs: "EPSG:4326" });
const transform: AffineTransform = { parameters: [2, 0.5, origin.x, 0.25, -3, origin.y] };
const asLocation = (x: number, y: number) =>
  fromWebMercator(applyAffineTransform(transform, { x, y }));

describe("mapCoordinateLookup", () => {
  it("locates a known modern coordinate in the source image", () => {
    const location = asLocation(125, 80);
    const result = mapCoordinateLookup(
      String(location.latitude),
      String(location.longitude),
      transform,
      400,
      300
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("Expected a location inside the image");
    expect(result.pixel.x).toBeCloseTo(125, 5);
    expect(result.pixel.y).toBeCloseTo(80, 5);
  });

  it("reports coordinates outside the image, rather than clamping to the sheet", () => {
    const location = asLocation(450, 80);
    expect(
      mapCoordinateLookup(
        String(location.latitude),
        String(location.longitude),
        transform,
        400,
        300
      )
    ).toEqual({ ok: false, reason: "outside-image" });
  });

  it("rejects missing, invalid and out-of-range locations and missing fits", () => {
    for (const [lat, lon] of [
      ["", "-85"],
      ["north", "-85"],
      ["90", "-85"],
      ["42", "181"]
    ]) {
      expect(mapCoordinateLookup(lat, lon, transform, 400, 300)).toEqual({
        ok: false,
        reason: "invalid-location"
      });
    }
    expect(mapCoordinateLookup("42", "-85", undefined, 400, 300)).toEqual({
      ok: false,
      reason: "invalid-transform"
    });
  });
});
