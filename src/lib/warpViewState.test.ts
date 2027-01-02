import { describe, expect, it } from "vitest";
import { demoProject } from "../data/demoProject";
import { analyzeGeoreference, fromWebMercator } from "./georeference";
import { validatePiecewiseWarp } from "./piecewiseWarp";
import { currentWorkingWarp, isDraftPreviewVisible, piecewiseQaAnalysis } from "./warpViewState";

const warp = validatePiecewiseWarp(
  {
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
  },
  100,
  100
);

describe("displayed local warp", () => {
  it("keeps the reviewed draft visible when a suggestion pin is edited", () => {
    const state = {
      showCandidate: true,
      candidateIsCurrent: true,
      candidateImageMatches: true,
      movingPoint: false,
      pendingHistoricPoint: false,
      editingSuggestion: false
    };
    expect(isDraftPreviewVisible(state)).toBe(true);
    expect(isDraftPreviewVisible({ ...state, editingSuggestion: true })).toBe(true);
    expect(isDraftPreviewVisible({ ...state, movingPoint: true })).toBe(false);
    expect(isDraftPreviewVisible({ ...state, candidateImageMatches: false })).toBe(false);
  });
  it("calculates coverage from actual warp fit support, excluding other enabled fit points", () => {
    const source = demoProject.controlPoints[0];
    const fitPoints = [
      { ...source, id: "fit1", historicPixel: { x: 0, y: 0 }, role: "fit" as const, enabled: true },
      {
        ...source,
        id: "fit2",
        historicPixel: { x: 100, y: 0 },
        role: "fit" as const,
        enabled: true
      },
      {
        ...source,
        id: "fit3",
        historicPixel: { x: 50, y: 50 },
        role: "fit" as const,
        enabled: true
      },
      {
        ...source,
        id: "other",
        historicPixel: { x: 0, y: 100 },
        role: "fit" as const,
        enabled: true
      }
    ];
    const baseline = analyzeGeoreference(fitPoints, 100, 100);
    expect(baseline.coverageRatio).toBe(1);
    expect(piecewiseQaAnalysis(baseline, warp, fitPoints).coverageRatio).toBe(0.5);
  });
  it("invalidates a working draft on any point or map context change", () => {
    const points = demoProject.controlPoints;
    const draft = {
      warp,
      imageSha256: "a".repeat(64),
      context: "map:3",
      pointSnapshot: JSON.stringify(points)
    };
    expect(currentWorkingWarp(draft, "map:3", points)).toBe(draft);
    expect(currentWorkingWarp(draft, "map:4", points)).toBeUndefined();
    expect(
      currentWorkingWarp(
        draft,
        "map:3",
        points.map((point, index) => (index === 0 ? { ...point, enabled: !point.enabled } : point))
      )
    ).toBeUndefined();
  });

  it("shows warp-based fit and independent-check errors instead of the affine residuals", () => {
    const point = {
      ...demoProject.controlPoints[0],
      historicPixel: { x: 25, y: 25 },
      modernLocation: fromWebMercator({ x: 280, y: -250 }),
      role: "check" as const,
      enabled: true
    };
    const baseline = analyzeGeoreference([point], 100, 100);
    const result = piecewiseQaAnalysis(baseline, warp, [point]);
    expect(result.checkRmseMeters).toBeCloseTo(5, 5);
    expect(result.residualMetersByPointId[point.id]).toBeCloseTo(5, 5);
    expect(result.warnings.join(" ")).toContain("provisional draft");
    expect(result.warnings.join(" ")).toContain("bounding box");
  });
});
