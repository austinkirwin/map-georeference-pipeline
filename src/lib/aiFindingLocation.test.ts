import { describe, expect, it } from "vitest";
import { demoProject } from "../data/demoProject";
import type { RevisionFinding } from "./reviewRevision";
import { findingHistoricPixel } from "./aiFindingLocation";

describe("AI finding locations", () => {
  it("resolves point findings against the current, possibly moved historic point", () => {
    const original = demoProject.controlPoints[0];
    const finding: RevisionFinding = {
      id: "f1",
      text: "Check the feature",
      target: { kind: "point", pointId: original.id }
    };
    const moved = { ...original, historicPixel: { x: 123, y: 456 } };
    expect(findingHistoricPixel(finding, [moved])).toEqual({ x: 123, y: 456 });
    expect(findingHistoricPixel(finding, [])).toBeUndefined();
  });

  it("uses native pixels for area findings and leaves whole-map findings unpinned", () => {
    const finding: RevisionFinding = {
      id: "f2",
      text: "Review this location",
      target: { kind: "pixel", historicPixel: { x: 42, y: 90 } }
    };
    expect(findingHistoricPixel(finding, [])).toEqual({ x: 42, y: 90 });
    expect(findingHistoricPixel({ ...finding, target: { kind: "map" } }, [])).toBeUndefined();
  });
});
