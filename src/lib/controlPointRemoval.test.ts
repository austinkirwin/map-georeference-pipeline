import { describe, expect, it } from "vitest";
import { createDemoControlPoints } from "../data/demoProject";
import { analyzeGeoreference } from "./georeference";
import { removeControlPoint, restoreControlPoint } from "./controlPointRemoval";

describe("control point pair removal and undo", () => {
  it("removes the entire selected record, leaving other fit and check points unchanged", () => {
    const points = createDemoControlPoints();
    const selected = points[1];
    const result = removeControlPoint(points, selected.id);
    expect(result.points).toHaveLength(points.length - 1);
    expect(result.points.some((point) => point.id === selected.id)).toBe(false);
    expect(result.removed).toEqual({ point: selected, index: 1 });
    expect(result.points).toEqual([...points.slice(0, 1), ...points.slice(2)]);
    expect(result.points.find((point) => point.role === "check")).toEqual(points[5]);
    expect(points[1]).toBe(selected);
  });

  it("restores the full pair and its original position while retaining intervening changes", () => {
    const points = createDemoControlPoints();
    const { points: remaining, removed } = removeControlPoint(points, points[2].id);
    const changed = remaining.map((point, index) =>
      index === 0 ? { ...point, label: "Edited neighboring landmark" } : point
    );
    const restored = restoreControlPoint(changed, removed!);
    expect(restored[2]).toEqual(points[2]);
    expect(restored[0].label).toBe("Edited neighboring landmark");
    expect(restored.map((point) => point.id)).toEqual(points.map((point) => point.id));
    expect(restoreControlPoint(restored, removed!)).toBe(restored);
  });

  it("leaves an unknown pair unchanged and never overwrites an existing ID during undo", () => {
    const points = createDemoControlPoints();
    expect(removeControlPoint(points, "missing")).toEqual({ points });
    expect(removeControlPoint(points, "missing").points).toBe(points);
    const edited = points.map((point, index) =>
      index === 0 ? { ...point, label: "Existing revised point" } : point
    );
    expect(restoreControlPoint(edited, { point: points[0], index: 0 })).toBe(edited);
    expect(edited[0].label).toBe("Existing revised point");
  });

  it("recalculates QA without using independent checks as fit points", () => {
    const points = createDemoControlPoints();
    const before = analyzeGeoreference(points, 4000, 3000);
    const check = points.find((point) => point.role === "check")!;
    const withoutCheck = analyzeGeoreference(
      removeControlPoint(points, check.id).points,
      4000,
      3000
    );
    expect(withoutCheck.transform).toEqual(before.transform);
    expect(withoutCheck.residualMetersByPointId[check.id]).toBeUndefined();
    expect(withoutCheck.checkRmseMeters).toBeDefined();

    const justThreeFit = points
      .filter((point) => point.role === "check")
      .concat(points.slice(0, 3));
    const onlyTwoFit = removeControlPoint(justThreeFit, points[0].id).points;
    const underdetermined = analyzeGeoreference(onlyTwoFit, 4000, 3000);
    expect(underdetermined.transform).toBeUndefined();
    expect(
      underdetermined.warnings.some((warning) => warning.includes("three enabled fit points"))
    ).toBe(true);
    expect(onlyTwoFit.filter((point) => point.role === "check")).toHaveLength(2);
  });
});
