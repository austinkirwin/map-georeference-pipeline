import { describe, expect, it } from "vitest";
import { demoProject } from "../data/demoProject";
import { moveControlPoint } from "./controlPointMoves";
import { analyzeGeoreference } from "./georeference";

describe("moveControlPoint", () => {
  it("moves only the historic half while retaining the point's role and metadata", () => {
    const points = demoProject.controlPoints.map((point) => ({ ...point }));
    const original = points[0];
    const originalPosition = { ...original.historicPixel };
    const position = { x: 123, y: 456 };
    const moved = moveControlPoint(points, original.id, { side: "historic", position });

    expect(moved[0]).toEqual({ ...original, historicPixel: position });
    expect(moved[0]).not.toBe(original);
    expect(moved[0].historicPixel).not.toBe(position);
    expect(moved[1]).toBe(points[1]);
    expect(points[0].historicPixel).toEqual(originalPosition);
  });

  it("moves only the modern half, including for disabled check points", () => {
    const points = demoProject.controlPoints.map((point) => ({ ...point }));
    const original = { ...points[5], enabled: false };
    points[5] = original;
    const position = { longitude: -88.2, latitude: 40.1, crs: "EPSG:4326" };
    const moved = moveControlPoint(points, original.id, { side: "modern", position });

    expect(moved[5]).toEqual({ ...original, modernLocation: position });
    expect(moved[5].modernLocation).not.toBe(position);
    expect(moved[5].enabled).toBe(false);
    expect(moved[5].role).toBe("check");
  });

  it("leaves the collection untouched when the target is missing", () => {
    const points = demoProject.controlPoints;
    expect(
      moveControlPoint(points, "missing", { side: "historic", position: { x: 1, y: 2 } })
    ).toBe(points);
  });

  it("changes check residuals without changing the fitted transform when a check moves", () => {
    const points = demoProject.controlPoints;
    const before = analyzeGeoreference(points, 4000, 3000);
    const check = points.find((point) => point.role === "check")!;
    const moved = moveControlPoint(points, check.id, {
      side: "modern",
      position: { ...check.modernLocation, longitude: check.modernLocation.longitude + 0.01 }
    });
    const after = analyzeGeoreference(moved, 4000, 3000);

    expect(after.transform).toEqual(before.transform);
    expect(after.residualMetersByPointId[check.id]).toBeGreaterThan(
      before.residualMetersByPointId[check.id] + 500
    );
  });

  it("refits when an enabled fit point moves", () => {
    const points = demoProject.controlPoints;
    const before = analyzeGeoreference(points, 4000, 3000);
    const fit = points.find((point) => point.role === "fit")!;
    const moved = moveControlPoint(points, fit.id, {
      side: "historic",
      position: { ...fit.historicPixel, x: fit.historicPixel.x + 300 }
    });
    const after = analyzeGeoreference(moved, 4000, 3000);

    expect(after.transform).toBeDefined();
    expect(after.transform).not.toEqual(before.transform);
    expect(after.fitRmseMeters).toBeGreaterThan(before.fitRmseMeters!);
  });
});
