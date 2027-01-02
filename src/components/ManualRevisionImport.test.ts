import { describe, expect, it } from "vitest";
import {
  canDisplayCandidatePreview,
  canDisplayMatchingFindings,
  findingsAtDraftPositions,
  previewQualityAnalysis
} from "./ManualRevisionImport";
import { demoProject } from "../data/demoProject";
import { analyzeGeoreference, fromWebMercator } from "../lib/georeference";
import { validatePiecewiseWarp } from "../lib/piecewiseWarp";

describe("matching review findings", () => {
  const context = {
    projectId: "kentwood-mi-zoning-1970",
    imageUrl: "/map.png",
    widthPx: 4090,
    heightPx: 3790,
    issueNumber: 3,
    pointSnapshot: "current-points"
  };

  it("displays only a checked, unchanged draft for the same idle map and point state", () => {
    const preview = { ...context, changedCount: 0 };
    expect(canDisplayMatchingFindings(preview, context, false, false)).toBe(true);
    expect(canDisplayMatchingFindings(preview, context, true, false)).toBe(false);
    expect(canDisplayMatchingFindings(preview, context, false, true)).toBe(false);
    expect(canDisplayMatchingFindings({ ...preview, changedCount: 1 }, context, false, false)).toBe(
      false
    );
    expect(
      canDisplayMatchingFindings(preview, { ...context, pointSnapshot: "edited" }, false, false)
    ).toBe(false);
    expect(canDisplayMatchingFindings(preview, { ...context, issueNumber: 4 }, false, false)).toBe(
      false
    );
    expect(
      canDisplayMatchingFindings(preview, { ...context, imageUrl: "/another.png" }, false, false)
    ).toBe(false);
  });

  it("shows candidate overlays only in the same idle map, Issue, image and point context", () => {
    expect(canDisplayCandidatePreview(context, context, false)).toBe(true);
    expect(canDisplayCandidatePreview(context, context, true)).toBe(false);
    expect(
      canDisplayCandidatePreview(context, { ...context, pointSnapshot: "new-points" }, false)
    ).toBe(false);
    expect(canDisplayCandidatePreview(context, { ...context, issueNumber: 9 }, false)).toBe(false);
    expect(canDisplayCandidatePreview(context, { ...context, imageUrl: "/other.png" }, false)).toBe(
      false
    );
    expect(canDisplayCandidatePreview(context, { ...context, projectId: "other-map" }, false)).toBe(
      false
    );
    expect(canDisplayCandidatePreview(context, { ...context, widthPx: 4000 }, false)).toBe(false);
  });
});

describe("revision preview quality", () => {
  it("reports the piecewise draft's independent check residual instead of the affine baseline", () => {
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
    const point = {
      ...demoProject.controlPoints[0],
      historicPixel: { x: 25, y: 25 },
      modernLocation: fromWebMercator({ x: 280, y: -250 }),
      role: "check" as const,
      enabled: true
    };
    const baseline = analyzeGeoreference([point], 100, 100);
    expect(previewQualityAnalysis({ analysis: baseline, candidatePoints: [point] })).toBe(baseline);
    const preview = previewQualityAnalysis({
      analysis: baseline,
      candidatePoints: [point],
      draftTransformation: warp
    });
    expect(preview.checkRmseMeters).toBeCloseTo(5, 5);
    expect(preview.warnings.join(" ")).toContain("provisional draft");
  });
});

describe("reviewed draft finding positions", () => {
  it("anchors point findings to reviewed pixels and preserves map and pixel findings", () => {
    const point = demoProject.controlPoints[0];
    const result = findingsAtDraftPositions(
      [
        { id: "point", text: "Check this", target: { kind: "point", pointId: point.id } },
        {
          id: "area",
          text: "Check area",
          target: { kind: "pixel", historicPixel: { x: 20, y: 30 } }
        },
        { id: "map", text: "Check map", target: { kind: "map" } }
      ],
      [point]
    );
    expect(result[0]).toEqual({
      id: "point",
      text: "Reviewed draft position; current point may differ. Check this",
      target: { kind: "pixel", historicPixel: point.historicPixel },
      reviewedPoint: { id: point.id, role: point.role, number: 1 }
    });
    expect(result[1].target).toEqual({ kind: "pixel", historicPixel: { x: 20, y: 30 } });
    expect(result[2].target).toEqual({ kind: "map" });
    expect(() =>
      findingsAtDraftPositions(
        [{ id: "missing", text: "x", target: { kind: "point", pointId: "missing" } }],
        [point]
      )
    ).toThrow();
  });
});
