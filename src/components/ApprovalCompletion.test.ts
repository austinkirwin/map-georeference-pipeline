import { describe, expect, it, vi } from "vitest";
import { issueReviewCompletionFeedback } from "./PointDataDownload";

describe("approval completion notification", () => {
  it("confirms a successful approval and explains the Issue stays open", () => {
    const notify = vi.fn();
    const feedback = issueReviewCompletionFeedback(
      { status: "submitted", savedSubmissionSha: "a".repeat(40) },
      42,
      true,
      "approved",
      false,
      notify
    );
    expect(feedback.kind).toBe("success");
    expect(notify).toHaveBeenCalledOnce();
    expect(notify).toHaveBeenCalledWith(expect.stringContaining("Issue #42 marked approved"));
    expect(notify).toHaveBeenCalledWith(expect.stringContaining("Issue remains open"));
  });

  it("warns when approval saved an earlier snapshot", () => {
    const notify = vi.fn();
    const feedback = issueReviewCompletionFeedback(
      { status: "submitted", savedSubmissionSha: "a".repeat(40) },
      42,
      true,
      "approved",
      true,
      notify
    );
    expect(feedback.kind).toBe("warning");
    expect(notify).toHaveBeenCalledOnce();
    expect(notify).toHaveBeenCalledWith(expect.stringContaining("earlier snapshot"));
    expect(notify).toHaveBeenCalledWith(expect.stringContaining("not included"));
  });

  it.each([
    { status: "body-unconfirmed" } as const,
    { status: "saved-label-incomplete", savedSubmissionSha: "a".repeat(40) } as const,
    { status: "invalid-review", message: "Invalid review" } as const,
    { status: "rejected" } as const
  ])("does not announce success when approval is $status", (result) => {
    const notify = vi.fn();
    const feedback = issueReviewCompletionFeedback(result, 42, true, "approved", false, notify);
    expect(feedback.kind).not.toBe("success");
    expect(notify).not.toHaveBeenCalled();
  });
});
