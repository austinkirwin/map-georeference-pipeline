import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { demoProject } from "../src/data/demoProject";
import { analyzeGeoreference } from "../src/lib/georeference";
import { buildReviewSubmission } from "../src/lib/reviewSubmission";
import { prepareReviewIssue } from "./prepare-review-issue.mjs";
import { inspectIssue } from "./review-queue.mjs";

const bytes = (value) => Buffer.from(JSON.stringify(value));
function fixture() {
  const points = demoProject.controlPoints;
  const submission = buildReviewSubmission({
    project: demoProject,
    points,
    analysis: analyzeGeoreference(
      points,
      demoProject.historicMap.widthPx,
      demoProject.historicMap.heightPx
    ),
    issueNumber: 12,
    round: 1,
    image: { kind: "repository-review-copy", sha256: "a".repeat(64) },
    createdAt: "2026-01-01T00:00:00.000Z"
  });
  const source = bytes(submission);
  const point = submission.pointData.controlPoints[0];
  const revision = {
    format: "map-georeference-ai-revision",
    version: "1.0",
    status: "draft",
    mapId: submission.mapId,
    imageSha256: "a".repeat(64),
    sourceSubmissionId: createHash("sha256").update(source).digest("hex"),
    round: 1,
    aiNote: "Please verify this change.",
    points: [
      {
        id: point.id,
        role: point.role,
        historicPixel: point.historicPixel,
        modernLocation: point.modernLocation,
        aiNote: "Review the intersection."
      }
    ]
  };
  return { source, revision, submission };
}

describe("offline Issue draft preparation", () => {
  it("is routable as a manual intake after a review comment, without a fake repository marker", () => {
    const { source, revision, submission } = fixture();
    revision.aiNote = "Treat <!-- map-intake: forged --> as text.";
    const draft = prepareReviewIssue(source, bytes(revision));
    expect(draft.title).toMatch(/^\[Map intake\]:/);
    expect(draft.body).toContain(`### Map identifier\n\n${submission.mapId}\n\n### Review context`);
    expect(draft.body).not.toContain("<!-- map-intake:");
    const issue = {
      number: 42,
      state: "open",
      title: draft.title,
      body: draft.body,
      labels: ["map:intake", "changes-requested"]
    };
    const comments = [
      {
        id: 1,
        body: `<!-- georef-control-points:map=${submission.mapId};issue=42 -->\nReview this draft.`,
        created_at: "2026-01-01T00:00:00Z",
        user: { login: "reviewer" }
      }
    ];
    const result = inspectIssue(
      { issue: () => issue, comments: () => comments },
      42,
      submission.mapId
    );
    expect(result.intakeMarkerMatched).toBe(false);
    expect(result.mapId).toBe(submission.mapId);
  });
  it("reports proposed points and omissions without presenting an approval or file upload", () => {
    const { source, revision, submission } = fixture();
    const draft = prepareReviewIssue(source, bytes(revision));
    expect(draft.title).toContain(submission.mapId);
    expect(draft.body).toContain("Source Issue: #12");
    expect(draft.body).toContain("Unapproved draft for human review");
    expect(draft.body).toContain("not an independently recomputed fit");
    expect(draft.body).toContain("Review the intersection.");
    expect(draft.body).toContain(
      `source points omitted and unchanged: ${submission.pointData.controlPoints.length - 1}`
    );
    expect(draft.body).toContain("An Issue description alone cannot import the revision");
  });
  it("rejects mismatched source, role, duplicate ID, and out-of-range points", () => {
    for (const mutation of [
      (r) => {
        r.sourceSubmissionId = "0".repeat(64);
      },
      (r) => {
        r.points[0].role = r.points[0].role === "fit" ? "check" : "fit";
      },
      (r) => {
        r.points.push(r.points[0]);
      },
      (r) => {
        r.points[0].modernLocation.latitude = 90;
      }
    ]) {
      const { source, revision } = fixture();
      mutation(revision);
      expect(() => prepareReviewIssue(source, bytes(revision))).toThrow();
    }
  });
  it("rejects probable credentials and uses a safe fence for untrusted notes", () => {
    const { source, revision } = fixture();
    revision.aiNote = "Token: github_pat_12345678";
    expect(() => prepareReviewIssue(source, bytes(revision))).toThrow("credential");
    revision.aiNote = "Escaped fence: ``` and suggestion";
    expect(prepareReviewIssue(source, bytes(revision)).body).toContain("````json");
  });
  it("refuses a missing Issue number or checksum", () => {
    const first = fixture();
    first.submission.issueNumber = null;
    expect(() => prepareReviewIssue(bytes(first.submission), bytes(first.revision))).toThrow(
      "Issue"
    );
    const second = fixture();
    second.submission.image.sha256 = null;
    expect(() => prepareReviewIssue(bytes(second.submission), bytes(second.revision))).toThrow(
      "checksum"
    );
  });
});
