import { describe, expect, it } from "vitest";
import { demoProject } from "../data/demoProject";
import { analyzeGeoreference } from "./georeference";
import {
  buildReviewSubmission,
  MAX_REVIEW_GUIDANCE_LENGTH,
  reviewSubmissionFileName
} from "./reviewSubmission";

const points = demoProject.controlPoints;
const analysis = analyzeGeoreference(points, 4000, 3000);
const input = {
  project: demoProject,
  points,
  analysis,
  issueNumber: 9,
  round: 2,
  image: { kind: "local-review-copy" as const, sha256: "AB".repeat(32) },
  createdAt: "2026-01-01T00:00:00Z"
};

describe("review submission handoff", () => {
  it("retains the versioned point record, source image digest, and independent checks", () => {
    const result = buildReviewSubmission(input);
    expect(result).toMatchObject({
      format: "map-georeference-review-submission",
      version: "1.0",
      status: "draft",
      mapId: demoProject.id,
      issueNumber: 9,
      round: 2,
      image: { kind: "local-review-copy", sha256: "ab".repeat(32) }
    });
    expect(result.pointData.controlPoints).toHaveLength(points.length);
    expect(result.pointData.controlPoints.map((p) => p.role)).toEqual(points.map((p) => p.role));
    expect(result.pointData.provisionalAnalysis).toMatchObject({
      fitRmseMeters: analysis.fitRmseMeters,
      checkRmseMeters: analysis.checkRmseMeters,
      residualMetersByPointId: analysis.residualMetersByPointId
    });
    expect(JSON.stringify(result)).not.toContain(demoProject.historicMap.rawImageUrl);
    expect(reviewSubmissionFileName(demoProject.id, 2)).toBe(
      `${demoProject.id}-review-round-2.json`
    );
  });

  it("makes missing image digest and issue explicit without inventing them", () => {
    const result = buildReviewSubmission({
      ...input,
      issueNumber: undefined,
      image: { kind: "repository-review-copy" }
    });
    expect(result.issueNumber).toBeNull();
    expect(result.image.sha256).toBeNull();
    expect(result).not.toHaveProperty("reviewerGuidance");
    expect(buildReviewSubmission({ ...input, reviewerGuidance: "  \n " })).not.toHaveProperty(
      "reviewerGuidance"
    );
  });

  it("records the optional AI control-point request only when explicitly selected", () => {
    expect(buildReviewSubmission(input)).not.toHaveProperty("requestAiControlPoints");
    expect(buildReviewSubmission({ ...input, requestAiControlPoints: false })).not.toHaveProperty(
      "requestAiControlPoints"
    );
    expect(buildReviewSubmission({ ...input, requestAiControlPoints: true })).toMatchObject({
      requestAiControlPoints: true
    });
    expect(() =>
      buildReviewSubmission({
        ...input,
        requestAiControlPoints: "true" as unknown as boolean
      })
    ).toThrow("true or false");
  });

  it("retains directed review suggestions as redacted plain text", () => {
    const result = buildReviewSubmission({
      ...input,
      reviewerGuidance:
        "  Check Fit 2 at 52nd and Kalamazoo. token=private-value https://example.com/map?secret=hidden <script>not executed</script>  "
    });
    expect(result.reviewerGuidance).toBe(
      "Check Fit 2 at 52nd and Kalamazoo. token=[redacted] [link omitted] <script>not executed</script>"
    );
    expect(JSON.stringify(result)).not.toContain("private-value");
    expect(JSON.stringify(result)).not.toContain("example.com");
  });

  it("rejects overlong review suggestions rather than silently truncating them", () => {
    expect(() =>
      buildReviewSubmission({ ...input, reviewerGuidance: "x".repeat(MAX_REVIEW_GUIDANCE_LENGTH) })
    ).not.toThrow();
    expect(() =>
      buildReviewSubmission({
        ...input,
        reviewerGuidance: "x".repeat(MAX_REVIEW_GUIDANCE_LENGTH + 1)
      })
    ).toThrow("Review suggestions");
  });

  it("rejects unsafe identifiers, rounds, issue numbers, and malformed digests", () => {
    expect(() =>
      buildReviewSubmission({ ...input, project: { ...demoProject, id: "../map" } })
    ).toThrow();
    expect(() => buildReviewSubmission({ ...input, round: 0 })).toThrow();
    expect(() => buildReviewSubmission({ ...input, round: 1.5 })).toThrow();
    expect(() => buildReviewSubmission({ ...input, issueNumber: -1 })).toThrow();
    expect(() =>
      buildReviewSubmission({ ...input, image: { ...input.image, sha256: "bad" } })
    ).toThrow();
    expect(() => reviewSubmissionFileName("../map", 1)).toThrow();
  });
});
