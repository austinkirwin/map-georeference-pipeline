import { describe, expect, it } from "vitest";
import { demoProject } from "../data/demoProject";
import { controlPointGeoJson } from "./ModernMapPane";

describe("modern-map control point markers", () => {
  it("matches separate fit and check numbering and retains disabled point numbers", () => {
    const [a, b, c, d] = demoProject.controlPoints;
    const points = [
      { ...a, role: "fit" as const, enabled: true },
      { ...b, role: "check" as const, enabled: true },
      { ...c, role: "fit" as const, enabled: false },
      { ...d, role: "fit" as const, enabled: true }
    ];
    const features = controlPointGeoJson(points).features;
    expect(features.map((feature) => [feature.properties.id, feature.properties.number])).toEqual([
      [a.id, 1],
      [b.id, 1],
      [d.id, 3]
    ]);
  });

  it("reveals and highlights the disabled point during a move without enabling it", () => {
    const point = { ...demoProject.controlPoints[0], enabled: false };
    expect(controlPointGeoJson([point]).features).toHaveLength(0);
    const result = controlPointGeoJson([point], undefined, point.id);
    expect(result.features[0].properties).toMatchObject({
      id: point.id,
      number: 1,
      moving: true,
      enabled: false
    });
  });
});
