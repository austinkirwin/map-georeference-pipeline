import { describe, expect, it } from "vitest";
import { formattedFindingText } from "./findingDisplay";

describe("finding display text", () => {
  it("omits Kentwood metric sentences while retaining neighboring advice", () => {
    expect(
      formattedFindingText(
        "Fit 1: projected residual 69.7 m. Verify the exact road/rail feature and both clicks; a residual alone does not identify which is wrong."
      )
    ).toBe(
      "Verify the exact road/rail feature and both clicks. It is uncertain which point needs correction."
    );
    expect(
      formattedFindingText(
        "Fit 3: Its feature identity and modern counterpart need verification; projected residual is 64.6 m."
      )
    ).toBe("Fit 3: Its feature identity and modern counterpart need verification.");
    expect(
      formattedFindingText(
        "Fit 5: projected residual is 73.0 m, the largest among fit points. Verify the feature and both placements; the residual does not establish which side is incorrect."
      )
    ).toBe("Verify the feature and both placements. It is uncertain which point needs correction.");
    expect(
      formattedFindingText(
        "Identify and verify landmarks. Fit RMSE 50.7 m and check RMSE 62.8 m are projected metres. The available data does not establish zoning."
      )
    ).toBe("Identify and verify landmarks. The available data does not establish zoning.");
  });

  it("preserves guidance in mixed sentences and leaves unrelated details unchanged", () => {
    expect(formattedFindingText("Residual is 20.2 m, verify the road and its source.")).toBe(
      "verify the road and its source."
    );
    expect(formattedFindingText("Verify the junction, where the residual is 4.5 m.")).toBe(
      "Verify the junction."
    );
    expect(formattedFindingText("Review the residual near the 44th Street bridge.")).toBe(
      "Review the residual near the 44th Street bridge."
    );
    expect(formattedFindingText("The residual is 22.4 m and verify the bridge.")).toBe(
      "verify the bridge."
    );
    const text =
      "Reviewed draft position; current point may differ. Fit 2: Check <road> on 52nd Street.";
    expect(formattedFindingText(text)).toBe(text);
  });

  it("gives a neutral prompt for a finding consisting only of a metric", () => {
    expect(formattedFindingText("Check 3: projected residual is 82.9 m.")).toBe(
      "Review this finding against the map and sources."
    );
    expect(
      formattedFindingText(
        "Reviewed draft position; current point may differ. Check 3: projected residual is 82.9 m."
      )
    ).toBe(
      "Reviewed draft position; current point may differ. Review this finding against the map and sources."
    );
  });
});
