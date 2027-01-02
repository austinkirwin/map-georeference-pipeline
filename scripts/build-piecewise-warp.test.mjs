import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { demoProject } from "../src/data/demoProject";
import { analyzeGeoreference } from "../src/lib/georeference";
import { buildReviewSubmission } from "../src/lib/reviewSubmission";
import { buildWarpFromReview } from "./build-piecewise-warp.mjs";

function draft(transform) {
  return buildReviewSubmission({
    project: demoProject,
    points: demoProject.controlPoints,
    analysis: analyzeGeoreference(demoProject.controlPoints, 4000, 3000),
    issueNumber: 12,
    round: 1,
    image: { kind: "repository-review-copy", sha256: "b".repeat(64) },
    createdAt: "2026-01-01T00:00:00.000Z",
    ...(transform ? { draftTransformation: transform } : {})
  });
}
function revisionFor(bytes) {
  return {
    format: "map-georeference-ai-revision",
    version: "1.0",
    status: "draft",
    mapId: demoProject.id,
    imageSha256: "b".repeat(64),
    sourceSubmissionId: createHash("sha256").update(bytes).digest("hex"),
    round: 1,
    points: [
      {
        id: demoProject.controlPoints[0].id,
        role: "fit",
        historicPixel: { x: 465, y: 460 },
        modernLocation: demoProject.controlPoints[0].modernLocation
      }
    ]
  };
}

describe("Codex local warp builder", () => {
  it("builds from the verified source or its bound revision without fitting checks", () => {
    const bytes = Buffer.from(JSON.stringify(draft()));
    const baseline = buildWarpFromReview(bytes);
    expect(baseline.fitPointIds).toEqual(["gcp-1", "gcp-2", "gcp-3", "gcp-4", "gcp-5"]);
    expect(
      baseline.vertices.some((v) => v.historicPixel.x === 700 && v.historicPixel.y === 2250)
    ).toBe(false);
    const revision = revisionFor(bytes);
    const revised = buildWarpFromReview(bytes, Buffer.from(JSON.stringify(revision)));
    expect(
      revised.vertices.some((v) => v.historicPixel.x === 465 && v.historicPixel.y === 460)
    ).toBe(true);
    expect(
      revised.vertices.some((v) => v.historicPixel.x === 460 && v.historicPixel.y === 460)
    ).toBe(false);
    expect(() =>
      buildWarpFromReview(
        bytes,
        Buffer.from(JSON.stringify({ ...revision, sourceSubmissionId: "c".repeat(64) }))
      )
    ).toThrow();
  });

  it("rebuilds an inherited warp when a fit point changes without weakening publishing validation", async () => {
    const { prepareReviewIssue } = await import("./prepare-review-issue.mjs");
    const initial = Buffer.from(JSON.stringify(draft()));
    const warp = buildWarpFromReview(initial);
    const sourceWithWarp = Buffer.from(JSON.stringify(draft(warp)));
    const revision = revisionFor(sourceWithWarp);
    const revisionBytes = Buffer.from(JSON.stringify(revision));
    expect(() =>
      prepareReviewIssue(sourceWithWarp, revisionBytes, { repositoryData: true })
    ).toThrow();
    const replacement = buildWarpFromReview(sourceWithWarp, revisionBytes);
    expect(
      replacement.vertices.some((v) => v.historicPixel.x === 465 && v.historicPixel.y === 460)
    ).toBe(true);
    const complete = Buffer.from(JSON.stringify({ ...revision, draftTransformation: replacement }));
    expect(() =>
      prepareReviewIssue(sourceWithWarp, complete, { repositoryData: true })
    ).not.toThrow();
  });
});
