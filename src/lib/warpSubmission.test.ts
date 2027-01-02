import { describe, expect, it } from "vitest";
import { demoProject } from "../data/demoProject";
import type { GroundControlPoint } from "../domain/types";
import { analyzeGeoreference, fromWebMercator } from "./georeference";
import { buildReviewSubmission } from "./reviewSubmission";
import { previewManualRevision } from "./manualRevisionImport";
import { validateReviewRevision } from "./reviewRevision";
import { validatePiecewiseWarp } from "./piecewiseWarp";

const mesh = validatePiecewiseWarp(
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
const point = (
  id: string,
  role: "fit" | "check",
  x: number,
  y: number,
  px: number,
  py: number
): GroundControlPoint => ({
  id,
  role,
  label: id,
  kind: "other",
  enabled: true,
  confidence: "medium",
  historicPixel: { x, y },
  modernLocation: fromWebMercator({ x: px, y: py })
});
const points = [
  point("fit1", "fit", 0, 0, 0, 0),
  point("fit2", "fit", 100, 0, 1000, 0),
  point("fit3", "fit", 50, 50, 550, -500),
  point("check1", "check", 25, 25, 280, -250)
];
const project = {
  ...demoProject,
  historicMap: { ...demoProject.historicMap, widthPx: 100, heightPx: 100 }
};
const analysis = analyzeGeoreference(points, 100, 100);
const imageSha = "a".repeat(64);
const sourceSha = "b".repeat(64);
const source = buildReviewSubmission({
  project,
  points,
  analysis,
  issueNumber: 42,
  round: 1,
  image: { kind: "repository-review-copy", sha256: imageSha }
});
const revision = {
  format: "map-georeference-ai-revision",
  version: "1.0",
  status: "draft",
  mapId: project.id,
  imageSha256: imageSha,
  sourceSubmissionId: sourceSha,
  round: 1,
  points: [],
  draftTransformation: mesh
};
const context = {
  mapId: project.id,
  imageSha256: imageSha,
  sourceSubmissionId: sourceSha,
  round: 1,
  widthPx: 100,
  heightPx: 100,
  sourcePoints: points
};

describe("draft warp review handoff", () => {
  it("validates and previews a revision warp with unchanged points and verified image", () => {
    expect(validateReviewRevision(revision, context).draftTransformation).toEqual(mesh);
    const preview = previewManualRevision({
      source,
      sourceFileSha256: sourceSha,
      imageSha256: imageSha,
      revision,
      project,
      issueNumber: 42,
      currentPoints: points
    });
    expect(preview.draftTransformation).toEqual(mesh);
    expect(preview.draftTransformationImageSha256).toBe(imageSha);
    expect(preview.candidatePoints).toEqual(points);
  });
  it("rejects checks, disabled or changed fit anchors, and a mismatched image", () => {
    expect(() =>
      validateReviewRevision(
        { ...revision, draftTransformation: { ...mesh, fitPointIds: ["fit1", "fit2", "check1"] } },
        context
      )
    ).toThrow();
    expect(() =>
      validateReviewRevision(revision, {
        ...context,
        sourcePoints: points.map((p) => (p.id === "fit3" ? { ...p, enabled: false } : p))
      })
    ).toThrow();
    expect(() =>
      validateReviewRevision(
        { ...revision, points: [{ ...points[2], historicPixel: { x: 51, y: 50 } }] },
        context
      )
    ).toThrow();
    expect(() =>
      validateReviewRevision({ ...revision, imageSha256: "c".repeat(64) }, context)
    ).toThrow();
  });
  it("includes both copies in a submitted draft with an image checksum", () => {
    const result = buildReviewSubmission({
      project,
      points,
      analysis,
      issueNumber: 42,
      round: 2,
      image: { kind: "repository-review-copy", sha256: imageSha },
      draftTransformation: mesh
    });
    expect(result.draftTransformation).toEqual(mesh);
    expect(result.pointData.draftTransformation).toEqual(mesh);
    expect(result.pointData.provisionalAnalysis.method).toBe("piecewise-affine");
    expect(result.pointData.provisionalAnalysis.transform).toBeNull();
    expect(result.pointData.provisionalAnalysis.fitRmseMeters).toBeCloseTo(0, 5);
    expect(result.pointData.provisionalAnalysis.checkRmseMeters).toBeCloseTo(5, 5);
    expect(() =>
      buildReviewSubmission({
        project,
        points,
        analysis,
        round: 2,
        image: { kind: "repository-review-copy" },
        draftTransformation: mesh
      })
    ).toThrow(/checksum/);
  });
  it("keeps the submitted warp on follow-up unless incompatible point edits are made", () => {
    const previous = buildReviewSubmission({
      project,
      points,
      analysis,
      issueNumber: 42,
      round: 1,
      image: { kind: "repository-review-copy", sha256: imageSha },
      draftTransformation: mesh
    });
    const nextRevision = { ...revision, draftTransformation: undefined };
    const input = {
      source: previous,
      sourceFileSha256: sourceSha,
      imageSha256: imageSha,
      revision: nextRevision,
      project,
      issueNumber: 42,
      currentPoints: points
    };
    expect(previewManualRevision(input).draftTransformation).toEqual(mesh);
    expect(() =>
      previewManualRevision({
        ...input,
        revision: { ...nextRevision, points: [{ ...points[2], historicPixel: { x: 51, y: 50 } }] }
      })
    ).toThrow();
    expect(() =>
      previewManualRevision({
        ...input,
        source: {
          ...previous,
          pointData: {
            ...previous.pointData,
            draftTransformation: { ...mesh, fitPointIds: ["fit1", "fit2", "check1"] }
          }
        }
      })
    ).toThrow();
  });
});
