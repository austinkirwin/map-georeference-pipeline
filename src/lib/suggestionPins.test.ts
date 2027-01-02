import { describe, expect, it } from "vitest";
import {
  validateSuggestionPins,
  MAX_SUGGESTION_PINS,
  setSuggestionPinLink,
  removeSuggestionPin
} from "./suggestionPins";
import { demoProject } from "../data/demoProject";
import { analyzeGeoreference } from "./georeference";
import { buildReviewSubmission } from "./reviewSubmission";
import { buildIssueReviewRequest } from "./issueReviewRequest";
import { buildReviewIssueBody } from "./issueReviewSection";

const pin = { id: "pin-1", historicPixel: { x: 150, y: 250 }, comment: " Check this street. " };
const points = demoProject.controlPoints;
const analysis = analyzeGeoreference(points, 4000, 3000);

describe("suggestion pins", () => {
  it("retains a local warp assessment request in exports and rejects contradictory or malformed flags", () => {
    const flagged = { ...pin, requestLocalWarp: true };
    const submission = buildReviewSubmission({
      project: demoProject,
      points,
      analysis,
      issueNumber: 42,
      round: 1,
      image: { kind: "repository-review-copy" },
      suggestionPins: [flagged]
    });
    expect(submission.suggestionPins[0].requestLocalWarp).toBe(true);
    expect(submission.pointData.suggestionPins).toEqual(submission.suggestionPins);
    expect(buildReviewIssueBody("Human notes", submission, "T".repeat(24))).toContain(
      "local warp assessment requested"
    );
    expect(
      buildIssueReviewRequest({
        project: demoProject,
        points,
        analysis,
        issueNumber: 42,
        suggestionPins: [flagged]
      })
    ).toContain("local warp assessment requested");
    expect(() =>
      validateSuggestionPins([{ ...pin, requestLocalWarp: "true" }], 4000, 3000)
    ).toThrow();
    expect(() =>
      validateSuggestionPins([{ ...pin, scope: "map", requestLocalWarp: true }], 4000, 3000)
    ).toThrow();
    expect(validateSuggestionPins([pin], 4000, 3000)[0]).not.toHaveProperty("requestLocalWarp");
  });
  it("preserves scope in both submission copies and treats legacy pins as small areas", () => {
    const scoped = [
      { ...pin, scope: "map" as const },
      { id: "pin-2", historicPixel: { x: 300, y: 350 }, comment: "Local", scope: "area" as const }
    ];
    const submission = buildReviewSubmission({
      project: demoProject,
      points,
      analysis,
      issueNumber: 42,
      round: 1,
      image: { kind: "repository-review-copy" },
      suggestionPins: scoped
    });
    expect(submission.suggestionPins.map((item) => item.scope)).toEqual(["map", "area"]);
    expect(submission.pointData.suggestionPins).toEqual(submission.suggestionPins);
    expect(validateSuggestionPins([pin], 4000, 3000)[0]).not.toHaveProperty("scope");
    expect(() => validateSuggestionPins([{ ...pin, scope: "other" }], 4000, 3000)).toThrow();
    expect(buildReviewIssueBody("Human notes", submission, "T".repeat(24))).toContain(
      "entire map; anchor pixel"
    );
    expect(
      buildIssueReviewRequest({
        project: demoProject,
        points,
        analysis,
        issueNumber: 42,
        suggestionPins: scoped
      })
    ).toContain("entire map; anchor historic image pixel");
  });
  it("links and unlinks both ways, rejects broken links, and removes backlinks with a deleted pin", () => {
    const first = { ...pin, comment: "First" };
    const second = { id: "pin-2", historicPixel: { x: 200, y: 300 }, comment: "Second" };
    const base = [first, second];
    const linked = setSuggestionPinLink(base, first.id, second.id, true);
    expect(linked[0].linkedPinIds).toEqual([second.id]);
    expect(linked[1].linkedPinIds).toEqual([first.id]);
    expect(base[0]).not.toHaveProperty("linkedPinIds");
    expect(validateSuggestionPins(linked, 4000, 3000)).toEqual(linked);
    expect(setSuggestionPinLink(linked, first.id, second.id, false)).toEqual(base);
    expect(removeSuggestionPin(linked, second.id)).toEqual([first]);
    for (const bad of [
      [{ ...first, linkedPinIds: [first.id] }],
      [{ ...first, linkedPinIds: ["missing"] }],
      [{ ...first, linkedPinIds: [second.id] }, second],
      [
        { ...first, linkedPinIds: [second.id, second.id] },
        { ...second, linkedPinIds: [first.id] }
      ]
    ])
      expect(() => validateSuggestionPins(bad, 4000, 3000)).toThrow();
    expect(() => setSuggestionPinLink(base, first.id, first.id, true)).toThrow();
  });

  it("preserves and describes linked pins in the review submission and Issue", () => {
    const linked = setSuggestionPinLink(
      [pin, { id: "pin-2", historicPixel: { x: 300, y: 350 }, comment: "Other location" }],
      "pin-1",
      "pin-2",
      true
    );
    const submission = buildReviewSubmission({
      project: demoProject,
      points,
      analysis,
      issueNumber: 42,
      round: 1,
      image: { kind: "repository-review-copy" },
      suggestionPins: linked
    });
    expect(submission.suggestionPins).toEqual(submission.pointData.suggestionPins);
    expect(submission.suggestionPins[0].linkedPinIds).toEqual(["pin-2"]);
    const issue = buildReviewIssueBody("Human notes", submission, "T".repeat(24));
    expect(issue).toContain("linked to Pin 2");
    expect(issue).toContain("linked to Pin 1");
    expect(
      buildIssueReviewRequest({
        project: demoProject,
        points,
        analysis,
        issueNumber: 42,
        suggestionPins: linked
      })
    ).toContain("linked to Pin 2");
  });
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
