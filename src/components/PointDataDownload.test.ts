import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { demoProject } from "../data/demoProject";
import { analyzeGeoreference } from "../lib/georeference";
import { buildReviewSubmission } from "../lib/reviewSubmission";
import {
  aiDraftSubmissionGuidance,
  confirmAiDraftSubmission,
  confirmReviewApproval,
  issueReviewCompletionFeedback,
  issueReviewFeedback,
  PointDataDownload,
  reviewSnapshotGuidance
} from "./PointDataDownload";

describe("submitting a displayed AI draft", () => {
  it("only proceeds when the reviewer confirms and explains what will be sent", () => {
    const confirm = vi.fn((_message: string) => false);
    expect(confirmAiDraftSubmission(true, false, confirm)).toBe(false);
    expect(confirm).toHaveBeenCalledOnce();
    expect(confirm.mock.calls[0][0]).toContain("displayed AI draft's points");
    expect(confirm.mock.calls[0][0]).toContain("working points will not be submitted or changed");
    expect(confirm.mock.calls[0][0]).toContain("unapproved");
    confirm.mockReturnValue(true);
    expect(confirmAiDraftSubmission(true, true, confirm)).toBe(true);
    expect(confirm.mock.calls[1][0]).toContain("earlier submission");
    confirm.mockClear();
    expect(confirmAiDraftSubmission(false, false, confirm)).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("records AI origin and keeps the visible candidate points and roles in the review draft", () => {
    const candidatePoints = demoProject.controlPoints.map((point) => ({ ...point }));
    const original = JSON.stringify(candidatePoints);
    const analysis = analyzeGeoreference(candidatePoints, 4000, 3000);
    const sha = "a".repeat(64);
    const draft = buildReviewSubmission({
      project: demoProject,
      points: candidatePoints,
      analysis,
      issueNumber: 42,
      round: 1,
      reviewerGuidance: aiDraftSubmissionGuidance(true, true, sha),
      image: { kind: "repository-review-copy", sha256: "b".repeat(64) }
    });
    expect(draft.pointData.controlPoints.map(({ id, role }) => ({ id, role }))).toEqual(
      candidatePoints.map(({ id, role }) => ({ id, role }))
    );
    expect(draft.reviewerGuidance).toContain("without applying or approving");
    expect(draft.reviewerGuidance).toContain("earlier submission");
    expect(draft.reviewerGuidance).toContain(sha);
    expect(draft.image.sha256).toBe("b".repeat(64));
    expect(JSON.stringify(candidatePoints)).toBe(original);
    expect(aiDraftSubmissionGuidance(false, false, sha)).toBeUndefined();
  });

  it("explains that displayed draft points are the data selected for submission", () => {
    const points = demoProject.controlPoints;
    const html = renderToStaticMarkup(
      createElement(PointDataDownload, {
        project: demoProject,
        controlPoints: points,
        analysis: analyzeGeoreference(points, 4000, 3000),
        suggestionPins: [],
        usingAiDraftPreview: true
      })
    );
    expect(html).toContain("Downloads and submissions use the displayed AI draft points");
    expect(html).toContain("AI-generated points require explicit human review");
  });
});

describe("explicit human approval", () => {
  it("asks for confirmation of the displayed snapshot, including warnings", () => {
    const confirm = vi.fn((_message: string) => false);
    expect(confirmReviewApproval("example-map", 42, true, true, true, confirm)).toBe(false);
    expect(confirm).toHaveBeenCalledOnce();
    const message = confirm.mock.calls[0][0];
    expect(message).toContain("example-map, Issue #42");
    expect(message).toContain("displayed AI draft's points");
    expect(message).toContain("not your separate working points");
    expect(message).toContain("marks the Issue approved");
    expect(message).toContain("Issue stays open");
    expect(message).toContain("earlier submission");
    expect(message).toContain("request for further AI points will not be included");
    confirm.mockReturnValue(true);
    expect(confirmReviewApproval("example-map", 42, false, false, false, confirm)).toBe(true);
    expect(confirm.mock.calls[1][0]).toContain("displayed working points");
  });

  it("records approval provenance without saying AI points remain unapproved", () => {
    const sha = "a".repeat(64);
    const guidance = reviewSnapshotGuidance("approved", true, true, sha);
    expect(guidance).toContain("reviewer explicitly requested approval");
    expect(guidance).toContain("originated in the displayed AI draft");
    expect(guidance).toContain("earlier submission");
    expect(guidance).toContain(sha);
    expect(guidance).not.toContain("without applying or approving");
    expect(guidance).toContain("does not establish a zoning determination");
  });

  it("does not claim success when approval could not be confirmed", () => {
    const incomplete = issueReviewFeedback(
      { status: "saved-label-incomplete", savedSubmissionSha: "a".repeat(40) },
      42,
      true,
      "approved"
    );
    expect(incomplete.kind).toBe("warning");
    expect(incomplete.message).toContain("Approval was not confirmed");
    expect(incomplete.message).toContain("may not match the current file");
    const success = issueReviewFeedback(
      { status: "submitted", savedSubmissionSha: "a".repeat(40) },
      42,
      true,
      "approved"
    );
    expect(success.kind).toBe("success");
    expect(success.message).toContain("Issue #42 marked approved");
    expect(success.message).toContain("remains open");
  });

  it("offers an approval action with an explanation when prerequisites are missing", () => {
    const points = demoProject.controlPoints;
    const html = renderToStaticMarkup(
      createElement(PointDataDownload, {
        project: demoProject,
        controlPoints: points,
        analysis: analyzeGeoreference(points, 4000, 3000),
        suggestionPins: []
      })
    );
    expect(html).toContain("Done / Approve");
    expect(html).toContain("data-approve-action");
    expect(html).toContain("data-approve-heading");
    expect(html).toContain("Issue stays open");
    expect(html).toContain("Approving requires a configured GitHub repository");
  });
});

describe("review submission feedback", () => {
  it("leaves local downloads enabled while an unverified saved warp blocks remote changes", () => {
    const points = demoProject.controlPoints;
    const html = renderToStaticMarkup(
      createElement(PointDataDownload, {
        project: demoProject,
        controlPoints: points,
        analysis: analyzeGeoreference(points, 4000, 3000),
        suggestionPins: [],
        remoteSubmitBlocked: true
      })
    );
    const buttons = html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? [];
    const download = buttons.find((button) => button.includes("Download review submission JSON"));
    const send = buttons.find((button) => button.includes("Submit review to Issue"));
    const approve = buttons.find((button) => button.includes("Done / Approve"));
    expect(download).toBeDefined();
    expect(download).not.toContain("disabled");
    expect(send).toContain("disabled");
    expect(approve).toContain("disabled");
    expect(html).toContain("Local downloads remain available");
  });
  it("shows a completion popup only for a confirmed review, including any image or snapshot warning", () => {
    const notify = vi.fn();
    const submitted = { status: "submitted" as const, savedSubmissionSha: "a".repeat(40) };
    const feedback = issueReviewCompletionFeedback(
      submitted,
      42,
      false,
      "changes-requested",
      true,
      notify
    );
    expect(feedback.kind).toBe("warning");
    expect(notify).toHaveBeenCalledOnce();
    expect(notify).toHaveBeenCalledWith(expect.stringContaining("Issue #42"));
    expect(notify.mock.calls[0][0]).toContain("checksum was unavailable");
    expect(notify.mock.calls[0][0]).toContain("earlier snapshot");
    expect(notify.mock.calls[0][0]).toContain("not included");
    notify.mockClear();
    issueReviewCompletionFeedback(
      { status: "body-unconfirmed" },
      42,
      true,
      "changes-requested",
      false,
      notify
    );
    issueReviewCompletionFeedback(
      { status: "saved-label-incomplete", savedSubmissionSha: "a".repeat(40) },
      42,
      true,
      "changes-requested",
      false,
      notify
    );
    issueReviewCompletionFeedback(
      { status: "rejected" },
      42,
      true,
      "changes-requested",
      false,
      notify
    );
    expect(notify).not.toHaveBeenCalled();
  });
  it("confirms only fully submitted reviews and identifies the Issue", () => {
    expect(
      issueReviewFeedback({ status: "submitted", savedSubmissionSha: "a".repeat(40) }, 42, true)
    ).toMatchObject({
      kind: "success",
      message: expect.stringContaining("Issue #42")
    });
    expect(
      issueReviewFeedback({ status: "submitted", savedSubmissionSha: "a".repeat(40) }, 42, false)
        .message
    ).toContain("checksum was unavailable");
  });

  it.each(["body-unconfirmed", "saved-label-incomplete"] as const)(
    "marks %s as a warning rather than success",
    (status) => {
      const result =
        status === "body-unconfirmed" ? { status } : { status, savedSubmissionSha: "a".repeat(40) };
      expect(issueReviewFeedback(result, 42, true).kind).toBe("warning");
    }
  );

  it("advises preserving the draft when a file write is uncertain", () => {
    const feedback = issueReviewFeedback({ status: "body-unconfirmed" }, 42, true);
    expect(feedback.message).toContain("may or may not have been saved");
    expect(feedback.message).toContain("Download the review submission JSON");
    expect(feedback.message).toContain("before retrying or reloading");
  });

  it("reports rejected and invalid reviews as errors", () => {
    expect(issueReviewFeedback({ status: "rejected" }, 42, true).kind).toBe("error");
    expect(issueReviewFeedback({ status: "invalid-review", message: "Invalid" }, 42, true)).toEqual(
      {
        kind: "error",
        message: "Invalid"
      }
    );
  });
});

describe("sharing a review with an open pin editor", () => {
  it("prevents downloads and copies until the suggestion is saved or cancelled", () => {
    const controlPoints = demoProject.controlPoints;
    const html = renderToStaticMarkup(
      createElement(PointDataDownload, {
        project: demoProject,
        controlPoints,
        analysis: analyzeGeoreference(controlPoints, 4000, 3000),
        suggestionPins: [],
        hasPendingSuggestion: true
      })
    );
    expect(html).toContain("Save or cancel the open map suggestion");
    const buttons = html.match(/<button\b[^>]*>/g) ?? [];
    expect(buttons).toHaveLength(7);
    // Forget token remains available even when the review is incomplete.
    expect(buttons.filter((button) => button.includes('disabled=""'))).toHaveLength(6);
  });

  it("explains how the reviewer token is kept and the Issue is updated", () => {
    const controlPoints = demoProject.controlPoints;
    const html = renderToStaticMarkup(
      createElement(PointDataDownload, {
        project: demoProject,
        controlPoints,
        analysis: analyzeGeoreference(controlPoints, 4000, 3000),
        suggestionPins: []
      })
    );
    expect(html).toContain('type="password"');
    expect(html).toContain("Save token in this browser");
    expect(html).toContain("Forget token");
    expect(html).toContain("local storage across tabs and browser");
    expect(html).toContain("repository file and mark the Issue changes");
    expect(html).toContain("Codex does not start automatically");
    expect(html).toContain("Issues and Contents read and write");
    expect(html).toContain("public even if later deleted");
  });

  it("offers an unchecked opt-in for AI-proposed landmark pairs", () => {
    const controlPoints = demoProject.controlPoints;
    const html = renderToStaticMarkup(
      createElement(PointDataDownload, {
        project: demoProject,
        controlPoints,
        analysis: analyzeGeoreference(controlPoints, 4000, 3000),
        suggestionPins: []
      })
    );
    const checkbox = html.match(/<input\b[^>]*type="checkbox"[^>]*>/)?.[0];
    expect(checkbox).toBeDefined();
    expect(checkbox).not.toMatch(/\bchecked(?:="")?/);
    expect(html).toContain("Ask AI to suggest its own landmark pairs");
    expect(html).toContain("fit and independent check points");
    expect(html).toContain("require your review and explicit");
  });
});
