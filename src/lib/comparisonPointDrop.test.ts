import { describe, expect, it } from "vitest";
import { demoProject } from "../data/demoProject";
import { moveControlPoint } from "./controlPointMoves";
import { applyAffineTransform, fromWebMercator, toWebMercator } from "./georeference";
import { resolveComparisonPointDrop, type ComparisonPointDropInput } from "./comparisonPointDrop";
import type { AffineTransform } from "./georeference";

const origin = toWebMercator({ longitude: -85.6, latitude: 42.9, crs: "EPSG:4326" });
const transform: AffineTransform = { parameters: [2, 0.5, origin.x, 0.25, -3, origin.y] };
const point = demoProject.controlPoints.find((candidate) => candidate.role === "check")!;
const locationForPixel = (x: number, y: number) =>
  fromWebMercator(applyAffineTransform(transform, { x, y }));
const defaultInput: ComparisonPointDropInput = {
  points: demoProject.controlPoints,
  id: point.id,
  side: "historic",
  location: locationForPixel(1200, 2100),
  currentTransform: transform,
  transformAtStart: { parameters: [...transform.parameters] },
  width: 4090,
  height: 3790,
  blocked: false
};

describe("resolveComparisonPointDrop", () => {
  it("converts a historic drop through the unchanged fit and preserves pair metadata when applied", () => {
    const result = resolveComparisonPointDrop(defaultInput);
    expect(result.ok).toBe(true);
    if (!result.ok || result.move.side !== "historic") throw new Error("Expected historic move");
    expect(result.move.position.x).toBeCloseTo(1200, 5);
    expect(result.move.position.y).toBeCloseTo(2100, 5);
    const updated = moveControlPoint(defaultInput.points, point.id, result.move);
    expect(updated.find((candidate) => candidate.id === point.id)).toEqual({
      ...point,
      historicPixel: result.move.position
    });
    expect(updated.find((candidate) => candidate.id === point.id)?.role).toBe("check");
  });

  it("normalizes a wrapped modern longitude while preserving all historic and role data", () => {
    const result = resolveComparisonPointDrop({
      ...defaultInput,
      side: "modern",
      location: { longitude: 274.4, latitude: 42.9, crs: "EPSG:4326" }
    });
    expect(result.ok).toBe(true);
    if (!result.ok || result.move.side !== "modern") throw new Error("Expected modern move");
    expect(result.move.position.longitude).toBeCloseTo(-85.6, 8);
    const updated = moveControlPoint(defaultInput.points, point.id, result.move);
    expect(updated.find((candidate) => candidate.id === point.id)).toEqual({
      ...point,
      modernLocation: result.move.position
    });
  });

  it("rejects pending edits and missing or disabled points without changing data", () => {
    expect(resolveComparisonPointDrop({ ...defaultInput, blocked: true })).toEqual({
      ok: false,
      reason: "blocked"
    });
    expect(resolveComparisonPointDrop({ ...defaultInput, id: "missing" })).toEqual({
      ok: false,
      reason: "missing-point"
    });
    const points = defaultInput.points.map((candidate) =>
      candidate.id === point.id ? { ...candidate, enabled: false } : candidate
    );
    expect(resolveComparisonPointDrop({ ...defaultInput, points })).toEqual({
      ok: false,
      reason: "missing-point"
    });
  });

  it("rejects a fit that changed after dragging began", () => {
    const changed: AffineTransform = {
      parameters: [2, 0.5, origin.x + 1, 0.25, -3, origin.y]
    };
    expect(resolveComparisonPointDrop({ ...defaultInput, currentTransform: changed })).toEqual({
      ok: false,
      reason: "stale-fit"
    });
    expect(resolveComparisonPointDrop({ ...defaultInput, currentTransform: undefined })).toEqual({
      ok: false,
      reason: "stale-fit"
    });
  });

  it("rejects out-of-range, invalid, and outside-image drops", () => {
    for (const location of [
      { longitude: Number.NaN, latitude: 42.9, crs: "EPSG:4326" },
      { longitude: -85.6, latitude: 86, crs: "EPSG:4326" },
      { longitude: -85.6, latitude: 42.9, crs: "EPSG:3857" }
    ]) {
      expect(resolveComparisonPointDrop({ ...defaultInput, location })).toEqual({
        ok: false,
        reason: "invalid-location"
      });
    }
    expect(
      resolveComparisonPointDrop({ ...defaultInput, location: locationForPixel(4200, 2100) })
    ).toEqual({ ok: false, reason: "outside-image" });
  });
});
