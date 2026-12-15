import { describe, expect, it } from "vitest";
import { canDisplayMatchingFindings } from "./ManualRevisionImport";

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
});
