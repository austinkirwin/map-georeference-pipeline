import { describe, expect, it } from "vitest";
import { fromWebMercator } from "./georeference";
import {
  analyzePiecewiseWarp,
  applyPiecewiseWarp,
  inversePiecewiseWarp,
  validatePiecewiseWarp,
  validateWarpPointProvenance
} from "./piecewiseWarp";
import type { GroundControlPoint } from "../domain/types";
import { buildPiecewiseWarp } from "./piecewiseWarpBuilder.mjs";

const raw = {
  method: "piecewise-affine",
  crs: "EPSG:3857",
  widthPx: 100,
  heightPx: 100,
  vertices: [
    { historicPixel: { x: 0, y: 0 }, projected: { x: 0, y: 0 } },
    { historicPixel: { x: 100, y: 0 }, projected: { x: 1000, y: 0 } },
    { historicPixel: { x: 100, y: 100 }, projected: { x: 1000, y: -1000 } },
    { historicPixel: { x: 0, y: 100 }, projected: { x: 0, y: -1000 } },
    { historicPixel: { x: 50, y: 50 }, projected: { x: 550, y: -500 } }
  ],
  triangles: [
    [0, 1, 4],
    [1, 2, 4],
    [2, 3, 4],
    [3, 0, 4]
  ],
  fitPointIds: ["fit1", "fit2", "fit3"]
};

function point(
  id: string,
  role: "fit" | "check",
  pixel: { x: number; y: number },
  projected: { x: number; y: number }
): GroundControlPoint {
  return {
    id,
    label: id,
    kind: "other",
    role,
    historicPixel: pixel,
    modernLocation: fromWebMercator(projected),
    confidence: "medium",
    enabled: true
  };
}

const points = [
  point("fit1", "fit", raw.vertices[0].historicPixel, raw.vertices[0].projected),
  point("fit2", "fit", raw.vertices[1].historicPixel, raw.vertices[1].projected),
  point("fit3", "fit", raw.vertices[4].historicPixel, raw.vertices[4].projected),
  point("check1", "check", { x: 25, y: 25 }, { x: 280, y: -250 })
];

describe("piecewise affine draft warp", () => {
  it("preserves the boundary, locally deforms the interior and inverts shared edges", () => {
    const warp = validatePiecewiseWarp(raw, 100, 100);
    expect(applyPiecewiseWarp(warp, { x: 0, y: 0 })).toEqual({ x: 0, y: 0 });
    expect(applyPiecewiseWarp(warp, { x: 50, y: 50 })).toEqual({ x: 550, y: -500 });
    expect(applyPiecewiseWarp(warp, { x: 25, y: 25 })).toEqual({ x: 275, y: -250 });
    expect(inversePiecewiseWarp(warp, { x: 275, y: -250 })).toEqual({ x: 25, y: 25 });
    expect(applyPiecewiseWarp(warp, { x: -1, y: 20 })).toBeUndefined();
    expect(inversePiecewiseWarp(warp, { x: 5000, y: 5000 })).toBeUndefined();
  });

  it("keeps check residuals independent from fitted vertices and warns about outside points", () => {
    const warp = validatePiecewiseWarp(raw, 100, 100);
    expect(() => validateWarpPointProvenance(warp, points)).not.toThrow();
    const analysis = analyzePiecewiseWarp(warp, [
      ...points,
      point("outside", "check", { x: 120, y: 2 }, { x: 10, y: 10 })
    ]);
    expect(analysis.fitRmseMeters).toBeCloseTo(0, 5);
    expect(analysis.checkRmseMeters).toBeCloseTo(5, 5);
    expect(analysis.residualVectorsByPointId.check1.east).toBeCloseTo(5, 5);
    expect(analysis.outsidePointIds).toEqual(["outside"]);
    const unsupportedFit = point("unfitted", "fit", { x: 20, y: 30 }, { x: 900, y: -800 });
    const withExtraFit = analyzePiecewiseWarp(warp, [...points, unsupportedFit]);
    expect(withExtraFit.fitRmseMeters).toBeCloseTo(0, 5);
    expect(withExtraFit.residualMetersByPointId.unfitted).toBeGreaterThan(100);
    expect(withExtraFit.warnings.join(" ")).toContain("not used to build the warp");
  });

  it("rejects malformed, incomplete, overlapping and folded meshes", () => {
    const candidates = [
      { ...raw, triangles: raw.triangles.slice(0, 3) },
      { ...raw, triangles: [...raw.triangles, raw.triangles[0]] },
      { ...raw, triangles: [[0, 1, 2], [0, 2, 3], ...raw.triangles] },
      {
        ...raw,
        vertices: raw.vertices.map((vertex, index) =>
          index === 4 ? { ...vertex, projected: { x: 2000, y: -500 } } : vertex
        )
      },
      { ...raw, vertices: [...raw.vertices, raw.vertices[0]] },
      { ...raw, fitPointIds: ["fit1", "fit1", "fit3"] },
      { ...raw, widthPx: 101 }
    ];
    for (const candidate of candidates)
      expect(() => validatePiecewiseWarp(candidate, 100, 100)).toThrow();
  });

  it("rejects check vertices, unsupported interior anchors, disabled points and fake coordinates", () => {
    const warp = validatePiecewiseWarp(raw, 100, 100);
    expect(() =>
      validateWarpPointProvenance(
        warp,
        points.map((p) => (p.id === "fit3" ? { ...p, role: "check" } : p))
      )
    ).toThrow();
    expect(() =>
      validateWarpPointProvenance(
        warp,
        points.map((p) => (p.id === "fit3" ? { ...p, enabled: false } : p))
      )
    ).toThrow();
    expect(() =>
      validateWarpPointProvenance(
        warp,
        points.map((p) =>
          p.id === "fit3" ? { ...p, modernLocation: { ...p.modernLocation, longitude: 3 } } : p
        )
      )
    ).toThrow();
    expect(() =>
      validateWarpPointProvenance({ ...warp, fitPointIds: ["fit1", "fit2", "other"] }, [
        ...points,
        point("other", "fit", raw.vertices[2].historicPixel, raw.vertices[2].projected)
      ])
    ).toThrow("Interior warp vertices");
  });

  it("builds a deterministic mesh from fit landmarks, using affine corners and excluding checks", () => {
    const fit4 = point("fit4", "fit", raw.vertices[2].historicPixel, raw.vertices[2].projected);
    const selected = [...points, fit4];
    const first = buildPiecewiseWarp(selected, 100, 100);
    const second = buildPiecewiseWarp([...selected].reverse(), 100, 100);
    expect(second).toEqual(first);
    expect(first.fitPointIds).toEqual(["fit1", "fit2", "fit3", "fit4"]);
    for (const landmark of selected.filter((item) => item.role === "fit")) {
      const vertex = first.vertices.find(
        (item) =>
          item.historicPixel.x === landmark.historicPixel.x &&
          item.historicPixel.y === landmark.historicPixel.y
      );
      expect(vertex).toBeDefined();
    }
    expect(
      first.vertices.some(
        (vertex) => vertex.historicPixel.x === 25 && vertex.historicPixel.y === 25
      )
    ).toBe(false);
    expect(() => validateWarpPointProvenance(first, selected)).not.toThrow();
    const invalid = [
      ...selected,
      point("conflicting-check", "check", { x: 0, y: 100 }, { x: 0, y: -1000 })
    ];
    expect(() => buildPiecewiseWarp(invalid, 100, 100)).toThrow(
      "check point cannot be a warp vertex"
    );
  });
});
