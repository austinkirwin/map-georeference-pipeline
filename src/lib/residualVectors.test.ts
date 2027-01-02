import { describe, expect, it } from "vitest";
import { demoProject } from "../data/demoProject";
import { analyzeGeoreference, fromWebMercator, toWebMercator } from "./georeference";
import { calculateResidualVectors } from "./residualVectors";

describe("calculateResidualVectors", () => {
  const origin = toWebMercator({ longitude: -85.6, latitude: 42.9, crs: "EPSG:4326" });
  const transform = {
    parameters: [2, 1, origin.x, 0.5, -2, origin.y] as [
      number,
      number,
      number,
      number,
      number,
      number
    ]
  };

  it("uses the visible local warp for residuals and reports pixels it cannot project", () => {
    const selected = fromWebMercator({ x: origin.x + 50, y: origin.y - 70 });
    const check = {
      ...demoProject.controlPoints[5],
      historicPixel: { x: 20, y: 30 },
      modernLocation: selected
    };
    const outside = { ...check, id: "outside", historicPixel: { x: 999, y: 999 } };
    const result = calculateResidualVectors(transform, [check, outside], (pixel) =>
      pixel.x === 20 ? { x: origin.x + 40, y: origin.y - 50 } : undefined
    );
    expect(result.vectors).toHaveLength(1);
    expect(result.vectors[0].role).toBe("check");
    expect(result.vectors[0].dxProjectedMeters).toBeCloseTo(10, 5);
    expect(result.vectors[0].dyProjectedMeters).toBeCloseTo(-20, 5);
    expect(result.invalidPointIds).toEqual(["outside"]);
  });

  it("gives the observed-minus-predicted direction and matches the projected residual", () => {
    const pixel = { x: 100, y: 50 };
    const predictedProjected = { x: origin.x + 250, y: origin.y - 50 };
    const observed = fromWebMercator({
      x: predictedProjected.x + 300,
      y: predictedProjected.y - 400
    });
    const point = {
      ...demoProject.controlPoints[0],
      historicPixel: pixel,
      modernLocation: observed
    };
    const result = calculateResidualVectors(transform, [point]);

    expect(result.invalidPointIds).toEqual([]);
    expect(result.vectors).toHaveLength(1);
    const vector = result.vectors[0];
    const predicted = fromWebMercator(predictedProjected);
    expect(vector.id).toBe(point.id);
    expect(vector.role).toBe("fit");
    expect(vector.predicted[0]).toBeCloseTo(predicted.longitude, 10);
    expect(vector.predicted[1]).toBeCloseTo(predicted.latitude, 10);
    expect(vector.observed).toEqual([observed.longitude, observed.latitude]);
    expect(vector.dxProjectedMeters).toBeCloseTo(300, 5);
    expect(vector.dyProjectedMeters).toBeCloseTo(-400, 5);
    expect(vector.residualProjectedMeters).toBeCloseTo(500, 5);
  });

  it("retains independent checks and zero-length residuals but excludes disabled points", () => {
    const selected = fromWebMercator(origin);
    const check = {
      ...demoProject.controlPoints[5],
      historicPixel: { x: 0, y: 0 },
      modernLocation: selected
    };
    const disabled = { ...check, id: "disabled", enabled: false };
    const { vectors, invalidPointIds } = calculateResidualVectors(transform, [check, disabled]);
    expect(vectors).toHaveLength(1);
    expect(vectors[0].id).toBe(check.id);
    expect(vectors[0].role).toBe("check");
    expect(vectors[0].residualProjectedMeters).toBeCloseTo(0, 6);
    expect(invalidPointIds).toEqual([]);
  });

  it("returns no vectors before a transform exists", () => {
    expect(calculateResidualVectors(undefined, demoProject.controlPoints)).toEqual({
      vectors: [],
      invalidPointIds: []
    });
  });

  it("agrees with the QA residual for both fit and independent check points", () => {
    const points = demoProject.controlPoints;
    const analysis = analyzeGeoreference(points, 4000, 3000);
    const result = calculateResidualVectors(analysis.transform, points);
    expect(result.vectors.some((vector) => vector.role === "fit")).toBe(true);
    expect(result.vectors.some((vector) => vector.role === "check")).toBe(true);
    for (const vector of result.vectors) {
      expect(vector.residualProjectedMeters).toBeCloseTo(
        analysis.residualMetersByPointId[vector.id],
        8
      );
    }
  });

  it("reports invalid enabled points and rejects out-of-world and non-finite predictions", () => {
    const point = { ...demoProject.controlPoints[0], id: "invalid" };
    const invalidCrs = { ...point, modernLocation: { ...point.modernLocation, crs: "unknown" } };
    const invalidLatitude = {
      ...point,
      modernLocation: { ...point.modernLocation, latitude: 89 }
    };
    const invalidPixel = { ...point, historicPixel: { x: Number.NaN, y: 0 } };
    const outOfWorld = { parameters: [1, 0, 20_037_509, 0, 1, 0] as typeof transform.parameters };
    for (const [candidate, fit] of [
      [invalidCrs, transform],
      [invalidLatitude, transform],
      [invalidPixel, transform],
      [point, outOfWorld],
      [point, { parameters: [Number.NaN, 0, 0, 0, 1, 0] as typeof transform.parameters }]
    ] as const) {
      expect(calculateResidualVectors(fit, [candidate])).toEqual({
        vectors: [],
        invalidPointIds: ["invalid"]
      });
    }
  });

  it("does not draw a misleading long residual across the antimeridian", () => {
    const west = toWebMercator({ longitude: -179, latitude: 0, crs: "EPSG:4326" });
    const fit = { parameters: [1, 0, west.x, 0, 1, west.y] as typeof transform.parameters };
    const point = {
      ...demoProject.controlPoints[0],
      historicPixel: { x: 0, y: 0 },
      modernLocation: { longitude: 179, latitude: 0, crs: "EPSG:4326" }
    };
    expect(calculateResidualVectors(fit, [point]).invalidPointIds).toEqual([point.id]);
  });
});
