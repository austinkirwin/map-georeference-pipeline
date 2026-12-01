import { describe, expect, it } from "vitest";
import { demoProject } from "../data/demoProject";
import { controlPointNumbers } from "./controlPointNumbers";

describe("control-point numbering", () => {
  it("numbers fit and independent checks separately, keeping numbers when disabled", () => {
    const template = demoProject.controlPoints[0];
    const points = [
      { ...template, id: "a", role: "fit" as const, enabled: true },
      { ...template, id: "b", role: "check" as const, enabled: true },
      { ...template, id: "c", role: "fit" as const, enabled: false },
      { ...template, id: "d", role: "check" as const, enabled: true },
      { ...template, id: "e", role: "fit" as const, enabled: true }
    ];
    expect([...controlPointNumbers(points)]).toEqual([
      ["a", 1],
      ["b", 1],
      ["c", 2],
      ["d", 2],
      ["e", 3]
    ]);
    expect([...controlPointNumbers(points.map((point) => ({ ...point, enabled: true })))]).toEqual([
      ...controlPointNumbers(points)
    ]);
  });
});
