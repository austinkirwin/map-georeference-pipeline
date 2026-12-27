import { describe, expect, it } from "vitest";
import { demoProject } from "../data/demoProject";
import { analyzeGeoreference } from "./georeference";
import { buildReviewSubmission } from "./reviewSubmission";
import {
  buildReviewIssueBody,
  JSON_START,
  JSON_END,
  SECTION_START,
  SECTION_END
} from "./issueReviewSection";

const token = "T".repeat(24);
const submission = buildReviewSubmission({
  project: demoProject,
  points: demoProject.controlPoints,
  analysis: analyzeGeoreference(
    demoProject.controlPoints,
    demoProject.historicMap.widthPx,
    demoProject.historicMap.heightPx
  ),
  issueNumber: 12,
  round: 1,
  image: { kind: "repository-review-copy", sha256: "a".repeat(64) },
  suggestionPins: [
    {
      id: "pin_1",
      historicPixel: { x: 100, y: 200 },
      comment: `Review <!-- georef-review-submission:end --> **here**`
    }
  ],
  createdAt: "2026-01-01T00:00:00Z"
});

describe("Issue review section", () => {
  it("round trips exact JSON bytes while preventing pin text from injecting markers", () => {
    const body = buildReviewIssueBody("Human context", submission, token);
    expect(body.startsWith("Human context\n\n### Georeference review submission")).toBe(true);
    expect(body.split(SECTION_END)).toHaveLength(2);
    expect(body).toContain("&lt;\\!-- georef-review-submission:end --&gt;");
    const encoded = body.split(JSON_START + "\n")[1].split("\n" + JSON_END)[0];
    expect(
      new TextDecoder().decode(
        Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0))
      )
    ).toBe(JSON.stringify(submission, null, 2));
  });
  it("replaces only the owned section and preserves text around it", () => {
    const first = buildReviewIssueBody("Original notes", submission, token) + "\n\nMore notes";
    const updated = buildReviewIssueBody(first, { ...submission, round: 2 }, token);
    expect(updated.startsWith("Original notes")).toBe(true);
    expect(updated.endsWith("\n\nMore notes")).toBe(true);
    expect(updated.split(SECTION_START)).toHaveLength(2);
    expect(updated).toContain("Draft review round 2");
  });
  it("makes the optional AI control-point request visible and preserves it in the exact JSON", () => {
    const requested = { ...submission, requestAiControlPoints: true as const };
    const body = buildReviewIssueBody("Human context", requested, token);
    expect(body).toContain("**AI control point request:**");
    expect(body).toContain("independent check points separate");
    const encoded = body.split(JSON_START + "\n")[1].split("\n" + JSON_END)[0];
    const decoded = JSON.parse(
      new TextDecoder().decode(
        Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0))
      )
    );
    expect(decoded.requestAiControlPoints).toBe(true);
    expect(buildReviewIssueBody("", submission, token)).not.toContain(
      "**AI control point request:**"
    );
  });
  it("rejects malformed markers and recognizable credentials", () => {
    expect(() => buildReviewIssueBody(JSON_START, submission, token)).toThrow("malformed");
    expect(() =>
      buildReviewIssueBody(SECTION_START + "\n" + SECTION_END, submission, token)
    ).toThrow("malformed");
    expect(() =>
      buildReviewIssueBody("", { ...submission, reviewerGuidance: token }, token)
    ).toThrow("credential");
    expect(() =>
      buildReviewIssueBody(
        "",
        { ...submission, reviewerGuidance: "github_pat_123456789012345" },
        token
      )
    ).toThrow("credential");
  });
});
