import { describe, expect, it } from "vitest";
import {
  canDisplayCandidatePreview,
  canDisplayMatchingFindings,
  findingsAtDraftPositions
} from "./ManualRevisionImport";
import { demoProject } from "../data/demoProject";

describe("matching review findings", () => {
  const context = {
    projectId: "kentwood-mi-zoning-1970",
    imageUrl: "/map.png",
    widthPx: 4090,
    heightPx: 3790,
    issueNumber: 3,
    pointSnapshot: "current-points"
  };

  it("displays only a checked, unchanged draft for the same idle map and point state", () => {
    const preview = { ...context, changedCount: 0 };
    expect(canDisplayMatchingFindings(preview, context, false, false)).toBe(true);
    expect(canDisplayMatchingFindings(preview, context, true, false)).toBe(false);
    expect(canDisplayMatchingFindings(preview, context, false, true)).toBe(false);
    expect(canDisplayMatchingFindings({ ...preview, changedCount: 1 }, context, false, false)).toBe(
      false
    );
    expect(
      canDisplayMatchingFindings(preview, { ...context, pointSnapshot: "edited" }, false, false)
    ).toBe(false);
    expect(canDisplayMatchingFindings(preview, { ...context, issueNumber: 4 }, false, false)).toBe(
      false
    );
    expect(
      canDisplayMatchingFindings(preview, { ...context, imageUrl: "/another.png" }, false, false)
    ).toBe(false);
  });

  it("shows candidate overlays only in the same idle map, Issue, image and point context", () => {
    expect(canDisplayCandidatePreview(context, context, false)).toBe(true);
    expect(canDisplayCandidatePreview(context, context, true)).toBe(false);
    expect(
      canDisplayCandidatePreview(context, { ...context, pointSnapshot: "new-points" }, false)
    ).toBe(false);
    expect(canDisplayCandidatePreview(context, { ...context, issueNumber: 9 }, false)).toBe(false);
    expect(canDisplayCandidatePreview(context, { ...context, imageUrl: "/other.png" }, false)).toBe(
      false
    );
    expect(canDisplayCandidatePreview(context, { ...context, projectId: "other-map" }, false)).toBe(
      false
    );
    expect(canDisplayCandidatePreview(context, { ...context, widthPx: 4000 }, false)).toBe(false);
  });
});

describe("reviewed draft finding positions", () => {
  it("anchors point findings to reviewed pixels and preserves map and pixel findings", () => {
    const point = demoProject.controlPoints[0];
    const result = findingsAtDraftPositions(
      [
        { id: "point", text: "Check this", target: { kind: "point", pointId: point.id } },
        {
          id: "area",
          text: "Check area",
          target: { kind: "pixel", historicPixel: { x: 20, y: 30 } }
        },
        { id: "map", text: "Check map", target: { kind: "map" } }
      ],
      [point]
    );
    expect(result[0]).toEqual({
      id: "point",
      text: "Reviewed draft position; current point may differ. Check this",
      target: { kind: "pixel", historicPixel: point.historicPixel },
      reviewedPoint: { id: point.id, role: point.role, number: 1 }
    });
    expect(result[1].target).toEqual({ kind: "pixel", historicPixel: { x: 20, y: 30 } });
    expect(result[2].target).toEqual({ kind: "map" });
    expect(() =>
      findingsAtDraftPositions(
        [{ id: "missing", text: "x", target: { kind: "point", pointId: "missing" } }],
        [point]
      )
    ).toThrow();
  });
});
