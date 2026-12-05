import { describe, expect, it } from "vitest";
import { validateSuggestionPins, MAX_SUGGESTION_PINS } from "./suggestionPins";
import { demoProject } from "../data/demoProject";
import { analyzeGeoreference } from "./georeference";
import { buildReviewSubmission } from "./reviewSubmission";
import { buildIssueReviewRequest } from "./issueReviewRequest";

const pin = { id: "pin-1", historicPixel: { x: 150, y: 250 }, comment: " Check this street. " };
const points = demoProject.controlPoints;
const analysis = analyzeGeoreference(points, 4000, 3000);

describe("suggestion pins", () => {
  it("validates map pixel bounds, identity and nonempty comments", () => {
    expect(validateSuggestionPins([pin], 4000, 3000)).toEqual([
      { ...pin, comment: "Check this street." }
    ]);
    for (const invalid of [
      [{ ...pin, historicPixel: { x: -1, y: 5 } }],
      [{ ...pin, historicPixel: { x: NaN, y: 5 } }],
      [{ ...pin, historicPixel: { x: 10, y: 3001 } }],
      [{ ...pin, comment: "  " }],
      [{ ...pin, comment: "a".repeat(2001) }],
      [{ ...pin, id: "../../bad" }],
      [pin, pin],
      Array.from({ length: MAX_SUGGESTION_PINS + 1 }, (_, i) => ({ ...pin, id: `p-${i}` }))
    ]) {
      expect(() => validateSuggestionPins(invalid, 4000, 3000)).toThrow();
    }
  });

  it("exports the same redacted pins in point data and the versioned review submission", () => {
    const result = buildReviewSubmission({
      project: demoProject,
      points,
      analysis,
      round: 1,
      image: { kind: "repository-review-copy" },
      suggestionPins: [{ ...pin, comment: "Review token=secret https://example.com/map" }]
    });
    expect(result.suggestionPins).toEqual(result.pointData.suggestionPins);
    expect(result.suggestionPins[0]).toEqual({
      ...pin,
      comment: "Review token=[redacted] [link omitted]"
    });
    expect(JSON.stringify(result)).not.toContain("example.com");
  });

  it("rejects comments that become too long after credential redaction", () => {
    const comment = "token=x ".repeat(250);
    expect(comment.length).toBe(2000);
    expect(() =>
      buildReviewSubmission({
        project: demoProject,
        points,
        analysis,
        round: 1,
        image: { kind: "repository-review-copy" },
        suggestionPins: [{ ...pin, comment }]
      })
    ).toThrow("too long after redaction");
  });

  it("includes pin coordinates and safely escaped suggestions in a manual Issue request", () => {
    const text = buildIssueReviewRequest({
      project: demoProject,
      points,
      analysis,
      issueNumber: 42,
      suggestionPins: [{ ...pin, comment: "Check <street> @reviewer token=secret" }]
    });
    expect(text).toContain("Pin 1, historic image pixel (150, 250)");
    expect(text).toContain("Check &lt;street&gt; &#64;reviewer token=[redacted]");
    expect(text).not.toContain("token=secret");
  });

  it("reports an oversized multibyte review draft rather than preparing an unusable handoff", () => {
    const suggestionPins = Array.from({ length: 100 }, (_, i) => ({
      id: `p-${i}`,
      historicPixel: { x: 150, y: 250 },
      comment: "地".repeat(2000)
    }));
    expect(() =>
      buildReviewSubmission({
        project: demoProject,
        points,
        analysis,
        round: 1,
        image: { kind: "repository-review-copy" },
        suggestionPins
      })
    ).toThrow("too large");
  });
});
