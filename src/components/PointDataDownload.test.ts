import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { demoProject } from "../data/demoProject";
import { analyzeGeoreference } from "../lib/georeference";
import { issueReviewFeedback, PointDataDownload } from "./PointDataDownload";

describe("review submission feedback", () => {
  it("confirms only fully submitted reviews and identifies the Issue", () => {
    expect(issueReviewFeedback({ status: "submitted" }, 42, true)).toMatchObject({
      kind: "success",
      message: expect.stringContaining("Issue #42")
    });
    expect(issueReviewFeedback({ status: "submitted" }, 42, false).message).toContain(
      "checksum was unavailable"
    );
  });

  it.each(["body-unconfirmed", "saved-label-incomplete"] as const)(
    "marks %s as a warning rather than success",
    (status) => {
      expect(issueReviewFeedback({ status }, 42, true).kind).toBe("warning");
    }
  );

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
    expect(buttons).toHaveLength(6);
    // Forget token remains available even when the review is incomplete.
    expect(buttons.filter((button) => button.includes('disabled=""'))).toHaveLength(5);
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
    expect(html).toContain("mark it changes requested");
    expect(html).toContain("A Codex operator must still process the queue");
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
