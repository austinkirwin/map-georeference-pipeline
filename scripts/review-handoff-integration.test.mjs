import { Buffer } from "node:buffer";
import { describe, expect, it, vi } from "vitest";
import { demoProject } from "../src/data/demoProject";
import { analyzeGeoreference } from "../src/lib/georeference";
import { buildReviewSubmission } from "../src/lib/reviewSubmission";
import { submitReviewToDropbox } from "./dropbox-review-submit.mjs";

describe("review handoff between Pages and Dropbox", () => {
  it("accepts the exact Page draft in an offline Dropbox dry run", async () => {
    const points = demoProject.controlPoints;
    const submission = buildReviewSubmission({
      project: demoProject,
      points,
      analysis: analyzeGeoreference(points, 4000, 3000),
      issueNumber: 12,
      round: 1,
      reviewerGuidance: "Check the Fit 2 street intersection.",
      image: { kind: "repository-review-copy", sha256: "ab".repeat(32) },
      createdAt: "2026-01-01T00:00:00.000Z"
    });
    const fetchImplementation = vi.fn();
    const result = await submitReviewToDropbox({
      bytes: Buffer.from(JSON.stringify(submission)),
      fetchImplementation,
      dryRun: true
    });
    expect(result.dryRun).toBe(true);
    expect(submission.reviewerGuidance).toBe("Check the Fit 2 street intersection.");
    expect(result.path).toContain(`/review-submissions/${demoProject.id}/round-1-`);
    expect(fetchImplementation).not.toHaveBeenCalled();
  });
});
