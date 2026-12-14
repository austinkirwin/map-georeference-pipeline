import { describe, expect, it } from "vitest";
import { extractRoadCandidates } from "./roadCandidates";

const point = { longitude: -85.6, latitude: 42.9 };

function road(name: string, coordinates: number[][], properties: Record<string, unknown> = {}) {
  return {
    type: "Feature",
    geometry: { type: "LineString", coordinates },
    properties: { name, ...properties }
  };
}

describe("nearby modern road candidates", () => {
  it("recognizes OpenMapTiles English road names when the default name is absent", () => {
    const english = road(
      "",
      [
        [-85.601, 42.9],
        [-85.599, 42.9]
      ],
      { name_en: "Main Street" }
    );
    expect(extractRoadCandidates(point, [english]).roads[0].name).toBe("Main Street");
  });

  it("finds nearby named lines and an unverified geometric crossing", () => {
    const horizontal = road("52nd Street", [
      [-85.602, 42.9],
      [-85.598, 42.9]
    ]);
    const vertical = road("East Paris Avenue", [
      [-85.6, 42.898],
      [-85.6, 42.902]
    ]);
    const result = extractRoadCandidates(point, [horizontal, vertical]);
    expect(result.roads.map((item) => item.name).sort()).toEqual([
      "52nd Street",
      "East Paris Avenue"
    ]);
    expect(result.intersections).toHaveLength(1);
    expect(result.intersections[0]).toMatchObject({
      roads: ["52nd Street", "East Paris Avenue"],
      distanceMeters: 0,
      location: point,
      gradeUnverified: true
    });
  });

  it("uses local ground distances, omits far roads, and merges tile duplicates by name", () => {
    const close = road("Main Street", [
      [-85.602, 42.9001],
      [-85.598, 42.9001]
    ]);
    const duplicate = road("Main Street", [
      [-85.601, 42.9001],
      [-85.599, 42.9001]
    ]);
    const distant = road("Far Road", [
      [-85.602, 42.902],
      [-85.598, 42.902]
    ]);
    const result = extractRoadCandidates(point, [close, duplicate, distant]);
    expect(result.roads).toHaveLength(1);
    expect(result.roads[0].distanceMeters).toBeCloseTo(11.1, 1);
    expect(result.roads[0].nearest.latitude).toBeCloseTo(42.9001, 7);
    expect(result.intersections).toEqual([]);
  });

  it("does not call different known layers intersections and marks ambiguous crossings unverified", () => {
    const eastWest = road(
      "East",
      [
        [-85.601, 42.9],
        [-85.599, 42.9]
      ],
      { layer: 1 }
    );
    const northSouth = road(
      "North",
      [
        [-85.6, 42.899],
        [-85.6, 42.901]
      ],
      { layer: 0 }
    );
    expect(extractRoadCandidates(point, [eastWest, northSouth]).intersections).toEqual([]);
    const noLevel = road("North", [
      [-85.6, 42.899],
      [-85.6, 42.901]
    ]);
    expect(extractRoadCandidates(point, [eastWest, noLevel]).intersections[0].gradeUnverified).toBe(
      true
    );
  });

  it("does not invent a named crossing from unnamed or malformed features", () => {
    const named = road("Main", [
      [-85.601, 42.9],
      [-85.599, 42.9]
    ]);
    const unnamed = road("", [
      [-85.6, 42.899],
      [-85.6, 42.901]
    ]);
    const broken = road("Broken", [
      [-85.6, 42.899],
      [NaN, 42.9],
      [-85.6, 42.901]
    ]);
    const result = extractRoadCandidates(point, [named, unnamed, broken, null]);
    expect(result.roads.map((item) => item.name)).toContain("Unnamed road");
    expect(result.intersections).toEqual([]);
    expect(extractRoadCandidates({ longitude: 181, latitude: 0 }, [named]).roads).toEqual([]);
  });

  it("handles nearby features straddling the antimeridian", () => {
    const result = extractRoadCandidates({ longitude: 179.9999, latitude: 0 }, [
      road("Date Line Road", [
        [179.9998, 0.0001],
        [-179.9998, 0.0001]
      ])
    ]);
    expect(result.roads).toHaveLength(1);
    expect(result.roads[0].distanceMeters).toBeCloseTo(11.1, 1);
    expect(Math.abs(result.roads[0].nearest.longitude)).toBeGreaterThan(179.99);
    const distant = extractRoadCandidates({ longitude: 0, latitude: 0 }, [
      road("Date Line Road", [
        [179.9998, 0],
        [-179.9998, 0]
      ])
    ]);
    expect(distant.roads).toEqual([]);
  });

  it("bounds input and output and strips secret-like untrusted feature names", () => {
    const close = Array.from({ length: 8 }, (_, i) =>
      road(`Road ${i}`, [
        [-85.601, 42.9 + i * 0.00001],
        [-85.599, 42.9 + i * 0.00001]
      ])
    );
    const limited = extractRoadCandidates(point, close);
    expect(limited.roads).toHaveLength(5);
    expect(limited.truncated).toBe(true);
    const token = "github_pat_" + "a".repeat(20);
    const redacted = extractRoadCandidates(point, [
      road(token, [
        [-85.601, 42.9],
        [-85.599, 42.9]
      ])
    ]);
    expect(redacted.roads[0].name).not.toContain(token);
    const huge = road(
      "Far",
      Array.from({ length: 20002 }, () => [-80, 40])
    );
    expect(extractRoadCandidates(point, [huge]).truncated).toBe(true);
  });
});
