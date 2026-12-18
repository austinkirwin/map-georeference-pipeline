import { describe, expect, it } from "vitest";
import { demoProject } from "../data/demoProject";
import { findingDisplayText, findingLocationLabel, withReviewedPoints } from "./displayFinding";

describe("finding point labels", () => {
  it("retains reviewed role and numbering when current points are reordered or removed", () => {
    const [first, second] = demoProject.controlPoints;
    const [finding] = withReviewedPoints(
      [{ id: "f", text: "Check this", target: { kind: "point", pointId: second.id } }],
      [first, second]
    );
    expect(findingLocationLabel(finding, [first, second])).toBe("Fit Point 2");
    expect(findingLocationLabel(finding, [second, first])).toBe(
      "Fit Point 1 (reviewed as Fit Point 2)"
    );
    expect(findingLocationLabel(finding, [first])).toBe("Fit Point 2 (not in current points)");
  });

  it("does not invent point labels for general locations or map-wide findings", () => {
    expect(
      findingLocationLabel(
        { id: "f", text: "Fit 2", target: { kind: "pixel", historicPixel: { x: 1, y: 2 } } },
        demoProject.controlPoints
      )
    ).toBe("Historic map location");
    expect(findingLocationLabel({ id: "m", text: "Check 1", target: { kind: "map" } }, [])).toBe(
      "Whole map"
    );
  });

  it("removes only a repeated, verified point prefix and keeps the reviewed-position warning", () => {
    const [first, second] = demoProject.controlPoints;
    const [finding] = withReviewedPoints(
      [
        {
          id: "f",
          text: "Reviewed draft position; current point may differ. Fit 2: Verify the crossing.",
          target: { kind: "point", pointId: second.id }
        }
      ],
      [first, second]
    );
    expect(findingDisplayText(finding)).toBe(
      "Reviewed draft position; current point may differ. Verify the crossing."
    );
    expect(findingDisplayText({ ...finding, text: "Fit 3: Check both." })).toBe(
      "Fit 3: Check both."
    );
  });
});
