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
});
