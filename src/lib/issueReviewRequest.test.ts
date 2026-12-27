import { describe, expect, it } from "vitest";
import { demoProject } from "../data/demoProject";
import { analyzeGeoreference } from "./georeference";
import { buildIssueReviewRequest } from "./issueReviewRequest";

const points = demoProject.controlPoints;
const analysis = analyzeGeoreference(points, 4000, 3000);
const input = { project: demoProject, points, analysis, issueNumber: 42 };

describe("manual Issue review request", () => {
  it("produces the matching marker, both point roles and reviewer suggestions", () => {
    const result = buildIssueReviewRequest({
      ...input,
      reviewRound: 2,
      reviewerGuidance: "Inspect whether Fit 2 matches the named intersection.",
      suggestionPins: [
        { id: "p1", historicPixel: { x: 130, y: 250 }, comment: "Check this crossing." }
      ]
    });
    expect(
      result.startsWith("<!-- georef-control-points:map=riverton-1930-demo;issue=42 -->")
    ).toBe(true);
    expect(result).toContain("## Reviewer suggestions for the textual review");
    expect(result).toContain("**Review round:** 2");
    expect(result).toContain("Inspect whether Fit 2 matches the named intersection.");
    expect(result).toContain("Pin 1, historic image pixel (130, 250): Check this crossing.");
    expect(result).toContain("| fit |");
    expect(result).toContain("| check |");
    expect(result).toContain("text only");
    expect(result).toContain("projected metres");
  });

  it("redacts links and credential-like text and escapes markup in labels and suggestions", () => {
    const result = buildIssueReviewRequest({
      ...input,
      project: { ...demoProject, title: "Map token=secret123" },
      points: [{ ...points[0], label: "<b>@someone https://example.com/private</b>" }],
      reviewerGuidance: "secret=private <!-- georef-control-points:map=other;issue=1 -->"
    });
    expect(result).not.toContain("secret123");
    expect(result).not.toContain("secret=private");
    expect(result).not.toContain("https://example.com");
    expect(result).not.toContain("@someone");
    expect(result).toContain("&lt;!-- georef-control-points:map=other;issue=1 --&gt;");
    expect(result.match(/<!-- georef-control-points:/g)).toHaveLength(1);
  });

  it("includes the optional landmark proposal request only when selected", () => {
    expect(buildIssueReviewRequest(input)).not.toContain("AI landmark proposal requested");
    const requested = buildIssueReviewRequest({ ...input, requestAiControlPoints: true });
    expect(requested).toContain("AI landmark proposal requested");
    expect(requested).toContain("keeping fit and independent check points separate");
    expect(requested).toContain("A human must review and explicitly apply");
  });

  it("rejects invalid identifiers and oversized requests instead of letting the workflow truncate them", () => {
    expect(() => buildIssueReviewRequest({ ...input, issueNumber: 0 })).toThrow();
    expect(() => buildIssueReviewRequest({ ...input, reviewRound: 0 })).toThrow();
    expect(() => buildIssueReviewRequest({ ...input, reviewRound: 10000 })).toThrow();
    expect(() =>
      buildIssueReviewRequest({ ...input, issueNumber: Number.MAX_SAFE_INTEGER + 1 })
    ).toThrow();
    expect(() =>
      buildIssueReviewRequest({ ...input, project: { ...demoProject, id: "../bad" } })
    ).toThrow();
    expect(() =>
      buildIssueReviewRequest({ ...input, reviewerGuidance: "x".repeat(2001) })
    ).toThrow();
    expect(() =>
      buildIssueReviewRequest({
        ...input,
        points: Array.from({ length: 500 }, (_, i) => ({ ...points[0], id: `point-${i}` }))
      })
    ).toThrow("16,000");
  });
});
