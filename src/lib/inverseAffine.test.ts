import { describe, expect, it } from "vitest";
import { applyAffineTransform, fromWebMercator, toWebMercator } from "./georeference";
import type { AffineTransform } from "./georeference";
import { historicPixelFromMapCoordinate } from "./inverseAffine";

const origin = toWebMercator({ longitude: -85.6, latitude: 42.9, crs: "EPSG:4326" });
const transform: AffineTransform = { parameters: [2, 0.5, origin.x, 0.25, -3, origin.y] };

function coordinateFor(x: number, y: number) {
  return fromWebMercator(applyAffineTransform(transform, { x, y }));
}

describe("historicPixelFromMapCoordinate", () => {
  it("inverts a rotated and sheared fit in the source image's native pixels", () => {
    const actual = historicPixelFromMapCoordinate(
      transform,
      coordinateFor(1200.25, 2150.75),
      4090,
      3790
    );
    expect(actual.ok).toBe(true);
    if (actual.ok) {
      expect(actual.pixel.x).toBeCloseTo(1200.25, 6);
      expect(actual.pixel.y).toBeCloseTo(2150.75, 6);
    }
  });

  it("accepts image edges and rejects drops just outside instead of clamping", () => {
    const simple: AffineTransform = { parameters: [1, 0, 0, 0, -1, 0] };
    const coordinate = (x: number, y: number) =>
      fromWebMercator(applyAffineTransform(simple, { x, y }));
    expect(historicPixelFromMapCoordinate(simple, coordinate(0, 0), 100, 100).ok).toBe(true);
    const farCorner = historicPixelFromMapCoordinate(simple, coordinate(100, 100), 100, 100);
    expect(farCorner.ok).toBe(true);
    expect(historicPixelFromMapCoordinate(simple, coordinate(100.5, 50), 100, 100)).toEqual({
      ok: false,
      reason: "outside-image"
    });
    expect(historicPixelFromMapCoordinate(simple, coordinate(50, -0.5), 100, 100)).toEqual({
      ok: false,
      reason: "outside-image"
    });
  });

  it("accepts all four corners after projecting a rotated and sheared Kentwood-scale image", () => {
    const width = 4090;
    const height = 3790;
    for (const [x, y] of [
      [0, 0],
      [width, 0],
      [width, height],
      [0, height]
    ]) {
      const result = historicPixelFromMapCoordinate(transform, coordinateFor(x, y), width, height);
      expect(result.ok, `corner ${x}, ${y}`).toBe(true);
      if (result.ok) {
        expect(result.pixel.x).toBeCloseTo(x, 5);
        expect(result.pixel.y).toBeCloseTo(y, 5);
      }
    }
  });

  it("snaps only tiny edge round-off to the image, rejecting meaningful outside drops", () => {
    const simple: AffineTransform = { parameters: [1, 0, 0, 0, -1, 0] };
    const coordinate = (x: number, y: number) =>
      fromWebMercator(applyAffineTransform(simple, { x, y }));
    const tinyOverflow = historicPixelFromMapCoordinate(
      simple,
      coordinate(-0.000001, 50),
      100,
      100
    );
    expect(tinyOverflow.ok).toBe(true);
    if (tinyOverflow.ok) expect(tinyOverflow.pixel.x).toBe(0);
    expect(historicPixelFromMapCoordinate(simple, coordinate(-0.0001, 50), 100, 100)).toEqual({
      ok: false,
      reason: "outside-image"
    });
    expect(historicPixelFromMapCoordinate(simple, coordinate(100.0001, 50), 100, 100)).toEqual({
      ok: false,
      reason: "outside-image"
    });
  });

  it("rejects absent, singular, nearly singular and nonfinite transforms", () => {
    const location = { longitude: 0, latitude: 0, crs: "EPSG:4326" };
    for (const invalid of [
      undefined,
      { parameters: [1, 2, 0, 2, 4, 0] as AffineTransform["parameters"] },
      { parameters: [1, 1, 0, 1, 1 + 1e-12, 0] as AffineTransform["parameters"] },
      { parameters: [1e-15, 0, 0, 0, 1, 0] as AffineTransform["parameters"] },
      { parameters: [NaN, 0, 0, 0, 1, 0] as AffineTransform["parameters"] }
    ]) {
      expect(historicPixelFromMapCoordinate(invalid, location, 100, 100)).toEqual({
        ok: false,
        reason: "invalid-transform"
      });
    }
  });

  it("rejects invalid dimensions, coordinate system and locations outside Web Mercator", () => {
    const location = { longitude: 0, latitude: 0, crs: "EPSG:4326" };
    expect(historicPixelFromMapCoordinate(transform, location, 0, 100)).toEqual({
      ok: false,
      reason: "invalid-dimensions"
    });
    for (const invalid of [
      { ...location, longitude: 181 },
      { ...location, latitude: 86 },
      { ...location, latitude: Number.NaN },
      { ...location, crs: "EPSG:3857" }
    ]) {
      expect(historicPixelFromMapCoordinate(transform, invalid, 100, 100)).toEqual({
        ok: false,
        reason: "invalid-location"
      });
    }
  });
});
