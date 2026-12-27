import { describe, expect, it } from "vitest";
import { validateReviewRevision, type RevisionContext } from "./reviewRevision";

const context: RevisionContext = {
  mapId: "kentwood-map",
  imageSha256: "a".repeat(64),
  sourceSubmissionId: "b".repeat(64),
  round: 2,
  widthPx: 4000,
  heightPx: 3000,
  sourcePoints: [
    { id: "fit-1", role: "fit" },
    { id: "check-1", role: "check" }
  ]
};
const fit = {
  id: "fit-1",
  role: "fit",
  historicPixel: { x: 25, y: 75 },
  modernLocation: { longitude: -85.6, latitude: 42.9, crs: "EPSG:4326" },
  aiNote: "Check the street corner."
};
const draft = {
  format: "map-georeference-ai-revision",
  version: "1.0",
  status: "draft",
  mapId: context.mapId,
  imageSha256: context.imageSha256,
  sourceSubmissionId: context.sourceSubmissionId,
  round: context.round,
  points: [fit],
  aiNote: "Draft needs human review."
};

describe("untrusted AI revision validation", () => {
  it("accepts an explicitly requested replacement proposal without changing fit/check roles", () => {
    const fitProposal = { ...fit, id: "ai-fit", label: "Proposed crossing", role: "fit" };
    const checkProposal = { ...fitProposal, id: "ai-check", role: "check" };
    const proposal = {
      ...draft,
      points: [],
      proposedPointSet: { mode: "replace", points: [fitProposal, checkProposal] },
      findings: [{ id: "f", text: "Verify", target: { kind: "point", pointId: "ai-check" } }]
    };
    expect(() => validateReviewRevision(proposal, context)).toThrow(/unrequested/);
    const checked = validateReviewRevision(proposal, { ...context, allowProposedPointSet: true });
    expect(checked.proposedPointSet?.points.map((point) => point.role)).toEqual(["fit", "check"]);
    expect(checked.omittedPointIds).toEqual([]);
    expect(() =>
      validateReviewRevision(
        {
          ...proposal,
          findings: [{ id: "f", text: "Verify", target: { kind: "point", pointId: "fit-1" } }]
        },
        { ...context, allowProposedPointSet: true }
      )
    ).toThrow(/finding target/);
  });

  it("rejects ambiguous, colliding, malformed or invalid replacement proposals", () => {
    const proposed = { ...fit, id: "ai-fit", label: "Crossing", role: "fit" };
    const allowed = { ...context, allowProposedPointSet: true };
    for (const point of [
      { ...proposed, id: "fit-1" },
      { ...proposed, id: "bad id" },
      { ...proposed, label: " " },
      { ...proposed, label: "bad\u0001text" },
      { ...proposed, role: "other" },
      { ...proposed, historicPixel: { x: -1, y: 0 } },
      { ...proposed, modernLocation: { ...proposed.modernLocation, latitude: 90 } },
      { ...proposed, enabled: true }
    ])
      expect(() =>
        validateReviewRevision(
          { ...draft, points: [], proposedPointSet: { mode: "replace", points: [point] } },
          allowed
        )
      ).toThrow();
    for (const set of [
      { mode: "replace", points: [] },
      { mode: "replace", points: [proposed, proposed] },
      { mode: "append", points: [proposed] }
    ])
      expect(() =>
        validateReviewRevision({ ...draft, points: [], proposedPointSet: set }, allowed)
      ).toThrow();
    expect(() =>
      validateReviewRevision(
        { ...draft, proposedPointSet: { mode: "replace", points: [proposed] } },
        allowed
      )
    ).toThrow();
    expect(() =>
      validateReviewRevision(
        {
          ...draft,
          points: [],
          omittedPointIds: ["fit-1"],
          proposedPointSet: { mode: "replace", points: [proposed] }
        },
        allowed
      )
    ).toThrow();
  });
  it("retains trusted identity and explicitly reports missing independent checks", () => {
    expect(validateReviewRevision(draft, context)).toEqual({
      ...draft,
      points: [fit],
      omittedPointIds: ["check-1"]
    });
    expect(validateReviewRevision({ ...draft, points: [] }, context).omittedPointIds).toEqual([
      "fit-1",
      "check-1"
    ]);
  });

  it("rejects mismatched provenance and unsupported approval claims", () => {
    for (const bad of [
      { ...draft, mapId: "another-map" },
      { ...draft, imageSha256: "c".repeat(64) },
      { ...draft, sourceSubmissionId: "c".repeat(64) },
      { ...draft, round: 3 },
      { ...draft, status: "approved" },
      { ...draft, aiNote: "x".repeat(2001) }
    ])
      expect(() => validateReviewRevision(bad, context)).toThrow();
  });

  it("rejects swapped roles, unknown or duplicate IDs and bad coordinates", () => {
    for (const candidate of [
      { ...fit, role: "check" },
      { ...fit, id: "unknown" },
      { ...fit, historicPixel: { x: -1, y: 0 } },
      { ...fit, historicPixel: { x: 4001, y: 0 } },
      { ...fit, historicPixel: { x: NaN, y: 0 } },
      { ...fit, modernLocation: { ...fit.modernLocation, latitude: 86 } },
      { ...fit, modernLocation: { ...fit.modernLocation, longitude: 181 } },
      { ...fit, modernLocation: { ...fit.modernLocation, crs: "EPSG:3857" } },
      { ...fit, aiNote: "x".repeat(2001) }
    ])
      expect(() => validateReviewRevision({ ...draft, points: [candidate] }, context)).toThrow();
    expect(() => validateReviewRevision({ ...draft, points: [fit, fit] }, context)).toThrow();
  });

  it("drops untrusted claims and preserves distinct fit and check roles", () => {
    const check = { ...fit, id: "check-1", role: "check" };
    const result = validateReviewRevision(
      { ...draft, approved: true, fitRmse: 0, points: [{ ...fit, enabled: false }, check] },
      context
    );
    expect(result).not.toHaveProperty("approved");
    expect(result).not.toHaveProperty("fitRmse");
    expect(result.points[0]).not.toHaveProperty("enabled");
    expect(result.points.map((point) => point.role)).toEqual(["fit", "check"]);
    expect(result.omittedPointIds).toEqual([]);
  });

  it("preserves bounded, unapproved findings for point, pixel and whole-map targets", () => {
    const findings = [
      {
        id: "finding-1",
        text: " Verify this check point. ",
        target: { kind: "point", pointId: "check-1" }
      },
      {
        id: "finding-2",
        text: "Review this area",
        target: { kind: "pixel", historicPixel: { x: 30, y: 40 } }
      },
      { id: "finding-3", text: "Check overall skew", target: { kind: "map" } }
    ];
    const result = validateReviewRevision({ ...draft, findings }, context);
    expect(result.findings).toEqual([
      { ...findings[0], text: "Verify this check point." },
      findings[1],
      findings[2]
    ]);
    expect(result.omittedPointIds).toContain("check-1");
    expect(validateReviewRevision(draft, context).findings).toBeUndefined();
  });

  it("rejects malformed, oversized and ambiguously located findings", () => {
    const good = { id: "finding-1", text: "Review", target: { kind: "point", pointId: "fit-1" } };
    for (const bad of [
      null,
      { ...good, id: "<script>" },
      { ...good, text: " " },
      { ...good, text: "x".repeat(2001) },
      { ...good, text: "bad\u0001text" },
      { ...good, target: { kind: "point", pointId: "unknown" } },
      { ...good, target: { kind: "point", pointId: "fit-1", historicPixel: { x: 1, y: 1 } } },
      { ...good, target: { kind: "pixel", historicPixel: { x: -1, y: 1 } } },
      { ...good, target: { kind: "pixel", historicPixel: { x: 1, y: 3001 } } },
      { ...good, target: { kind: "pixel", historicPixel: { x: NaN, y: 1 } } },
      { ...good, target: { kind: "map", pointId: "fit-1" } }
    ])
      expect(() => validateReviewRevision({ ...draft, findings: [bad] }, context)).toThrow();
    expect(() => validateReviewRevision({ ...draft, findings: [good, good] }, context)).toThrow();
    expect(() =>
      validateReviewRevision({ ...draft, findings: Array(101).fill(good) }, context)
    ).toThrow();
  });
});
