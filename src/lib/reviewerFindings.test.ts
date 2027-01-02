import { describe, expect, it } from "vitest";
import type { RevisionFinding } from "./reviewRevision";
import { separateReviewerFindings } from "./reviewerFindings";

const pins = [
  { id: "pin-1", historicPixel: { x: 12, y: 34 }, comment: "Alignment is slightly off" },
  { id: "pin-2", historicPixel: { x: 90, y: 70 }, comment: "Review this area" }
];
const source = { suggestionPins: pins, pointData: { suggestionPins: pins } };
const finding: RevisionFinding = {
  id: "reviewer-pin-1",
  text: "Reviewer pin 1: Alignment is slightly off",
  target: { kind: "pixel", historicPixel: { x: 12, y: 34 } }
};

describe("reviewer findings from the verified source", () => {
  it("retains requested local warp assessment and rejects inconsistent source copies", () => {
    const flagged = { ...pins[0], requestLocalWarp: true };
    const verified = separateReviewerFindings(
      { suggestionPins: [flagged], pointData: { suggestionPins: [flagged] } },
      [],
      100,
      100
    );
    expect(verified.reviewerFindings[0]).toMatchObject({
      requestLocalWarp: true,
      target: { kind: "pixel", historicPixel: flagged.historicPixel }
    });
    const mismatch = separateReviewerFindings(
      { suggestionPins: [flagged], pointData: { suggestionPins: [pins[0]] } },
      [],
      100,
      100
    );
    expect(mismatch.reviewerFindings).toEqual([]);
    expect(mismatch.warning).toContain("could not be verified");
    const legacy = separateReviewerFindings(
      {
        suggestionPins: [{ ...pins[0], requestLocalWarp: false }],
        pointData: { suggestionPins: [pins[0]] }
      },
      [],
      100,
      100
    );
    expect(legacy.reviewerFindings).toHaveLength(1);
  });
  it("displays map-wide suggestions without implying their anchor is the problem location", () => {
    const mapPin = { ...pins[0], scope: "map" };
    const scopedSource = { suggestionPins: [mapPin], pointData: { suggestionPins: [mapPin] } };
    const result = separateReviewerFindings(scopedSource, [], 100, 100);
    expect(result.reviewerFindings[0]).toMatchObject({ scope: "map", target: { kind: "map" } });
    const mismatch = separateReviewerFindings(
      { suggestionPins: [mapPin], pointData: { suggestionPins: [pins[0]] } },
      [],
      100,
      100
    );
    expect(mismatch.reviewerFindings).toEqual([]);
    expect(mismatch.warning).toContain("could not be verified");
    const compatible = separateReviewerFindings(
      { suggestionPins: [{ ...pins[0], scope: "area" }], pointData: { suggestionPins: [pins[0]] } },
      [],
      100,
      100
    );
    expect(compatible.reviewerFindings[0].target.kind).toBe("pixel");
  });
  it("preserves reciprocal links in reviewer snapshots and rejects conflicting copies", () => {
    const linked = [
      { ...pins[0], linkedPinIds: [pins[1].id] },
      { ...pins[1], linkedPinIds: [pins[0].id] }
    ];
    const result = separateReviewerFindings(
      { suggestionPins: linked, pointData: { suggestionPins: linked } },
      [],
      100,
      100
    );
    expect(result.reviewerFindings.map((item) => item.linkedPinNumbers)).toEqual([[2], [1]]);
    const mismatch = separateReviewerFindings(
      { suggestionPins: linked, pointData: { suggestionPins: pins } },
      [],
      100,
      100
    );
    expect(mismatch.reviewerFindings).toEqual([]);
    expect(mismatch.warning).toContain("could not be verified");
  });
  it("separates source pins and deduplicates the exact legacy copy", () => {
    const ai: RevisionFinding = { id: "ai", text: "Check", target: { kind: "map" } };
    const result = separateReviewerFindings(source, [finding, ai], 100, 100);
    expect(result.aiFindings).toEqual([ai]);
    expect(result.reviewerFindings).toEqual([
      {
        id: "source-reviewer-pin:pin-1",
        origin: "reviewer",
        reviewerPinNumber: 1,
        text: pins[0].comment,
        target: { kind: "pixel", historicPixel: pins[0].historicPixel }
      },
      {
        id: "source-reviewer-pin:pin-2",
        origin: "reviewer",
        reviewerPinNumber: 2,
        text: pins[1].comment,
        target: { kind: "pixel", historicPixel: pins[1].historicPixel }
      }
    ]);
    expect(result.warning).toBeUndefined();
    expect(finding.text).toBe("Reviewer pin 1: Alignment is slightly off");
  });

  it("never infers reviewer origin from an ID, a different note, or different target", () => {
    const alternatives: RevisionFinding[] = [
      { ...finding, text: "Reviewer pin 1: A changed comment" },
      { ...finding, target: { kind: "pixel", historicPixel: { x: 12, y: 35 } } },
      { ...finding, target: { kind: "map" } },
      { ...finding, id: "ai-pin", text: finding.text },
      { ...finding, id: "reviewer-pin-2" }
    ];
    for (const item of alternatives) {
      const result = separateReviewerFindings(source, [item], 100, 100);
      expect(result.aiFindings).toEqual([item]);
      expect(result.reviewerFindings).toHaveLength(2);
    }
    expect(separateReviewerFindings({}, [finding], 100, 100)).toEqual({
      aiFindings: [finding],
      reviewerFindings: []
    });
  });

  it("does not attribute malformed, duplicate, or conflicting pin copies", () => {
    const badSources = [
      { suggestionPins: [pins[0], pins[0]] },
      { suggestionPins: [{ ...pins[0], historicPixel: { x: 101, y: 2 } }] },
      { suggestionPins: pins, pointData: { suggestionPins: [pins[0]] } },
      { suggestionPins: "not-an-array" }
    ];
    for (const bad of badSources) {
      const result = separateReviewerFindings(bad, [finding], 100, 100);
      expect(result.aiFindings).toEqual([finding]);
      expect(result.reviewerFindings).toEqual([]);
      expect(result.warning).toContain("could not be verified");
    }
  });

  it("accepts a single available source copy and avoids identifier collisions", () => {
    const collision: RevisionFinding = {
      id: "source-reviewer-pin:pin-1",
      text: "Other",
      target: { kind: "map" }
    };
    const result = separateReviewerFindings(
      { pointData: { suggestionPins: pins } },
      [collision],
      100,
      100
    );
    expect(result.aiFindings).toEqual([collision]);
    expect(result.reviewerFindings[0].id).not.toBe(collision.id);
    expect(new Set([collision.id, ...result.reviewerFindings.map((pin) => pin.id)]).size).toBe(3);
  });
});
