import { describe, expect, it } from "vitest";
import { demoProject } from "../data/demoProject";
import type { GroundControlPoint } from "../domain/types";
import { analyzeGeoreference, fromWebMercator } from "./georeference";
import { validatePiecewiseWarp } from "./piecewiseWarp";
import { buildReviewSubmission } from "./reviewSubmission";
import { restoreSubmittedWarp } from "./restoreSubmittedWarp";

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
const point = (id: string, x: number, y: number, X: number, Y: number): GroundControlPoint => ({
  id,
  label: id,
  kind: "other",
  role: "fit",
  enabled: true,
  confidence: "medium",
  historicPixel: { x, y },
  modernLocation: fromWebMercator({ x: X, y: Y })
});
const points = [
  point("fit1", 0, 0, 0, 0),
  point("fit2", 100, 0, 1000, 0),
  point("fit3", 50, 50, 550, -500)
];
const project = {
  ...demoProject,
  historicMap: { ...demoProject.historicMap, widthPx: 100, heightPx: 100 }
};
const imageSha256 = "a".repeat(64),
  sourceSha256 = "b".repeat(64);
const source = buildReviewSubmission({
  project,
  points,
  analysis: analyzeGeoreference(points, 100, 100),
  issueNumber: 42,
  round: 1,
  image: { kind: "repository-review-copy", sha256: imageSha256 },
  draftTransformation: warp
});
const input = {
  source,
  sourceSha256,
  imageSha256,
  project,
  issueNumber: 42,
  currentPoints: points
};

describe("restoring a submitted warp", () => {
  it("restores matching points, or reconstructs them only in a fresh session", () => {
    expect(restoreSubmittedWarp(input)).toMatchObject({ warp, imageSha256, points });
    expect(restoreSubmittedWarp({ ...input, currentPoints: [] })).toMatchObject({ warp, points });
  });
  it("rejects changed points, wrong image, wrong issue, and mismatching warp copies", () => {
    expect(() => restoreSubmittedWarp({ ...input, imageSha256: "c".repeat(64) })).toThrow();
    expect(() => restoreSubmittedWarp({ ...input, issueNumber: 43 })).toThrow();
    expect(() =>
      restoreSubmittedWarp({
        ...input,
        currentPoints: points.map((p, i) => (i ? p : { ...p, historicPixel: { x: 1, y: 0 } }))
      })
    ).toThrow();
    expect(() =>
      restoreSubmittedWarp({ ...input, source: { ...source, draftTransformation: undefined } })
    ).toThrow();
  });
  it("leaves affine-only submissions untouched", () => {
    expect(restoreSubmittedWarp({ ...input, source: { pointData: {} } })).toBeUndefined();
  });
});
