import { describe, expect, it, vi } from "vitest";
import type { GroundControlPoint } from "../domain/types";
import { captureRoadCandidates, type RoadCaptureMap } from "./roadCandidateCapture";

const point: GroundControlPoint = {
  id: "point-1",
  label: "Intersection",
  kind: "road_intersection",
  role: "fit",
  confidence: "medium",
  enabled: true,
  historicPixel: { x: 12, y: 20 },
  modernLocation: { longitude: -85.6, latitude: 42.9, crs: "EPSG:4326" }
};

function mapStub(overrides: Partial<RoadCaptureMap> = {}): RoadCaptureMap {
  return {
    getZoom: () => 16,
    isStyleLoaded: () => true,
    areTilesLoaded: () => true,
    isMoving: () => false,
    getCanvas: () => ({ clientWidth: 800, clientHeight: 800 }),
    project: ([lon, lat]) => ({ x: 400 + (lon + 85.6) * 100000, y: 400 - (lat - 42.9) * 100000 }),
    getStyle: () => ({
      sources: { openmaptiles: { type: "vector" } },
      layers: [{ source: "openmaptiles", "source-layer": "transportation_name" }]
    }),
    querySourceFeatures: () => [
      {
        type: "Feature",
        geometry: {
          type: "LineString",
          coordinates: [
            [-85.601, 42.9],
            [-85.599, 42.9]
          ]
        },
        properties: { name: "Main Street", class: "minor" }
      },
      {
        type: "Feature",
        geometry: {
          type: "LineString",
          coordinates: [
            [-85.6, 42.899],
            [-85.6, 42.901]
          ]
        },
        properties: { name: "Oak Avenue", class: "minor" }
      },
      {
        type: "Feature",
        geometry: {
          type: "LineString",
          coordinates: [
            [-85.6, 42.899],
            [-85.6, 42.901]
          ]
        },
        properties: { name: "Rail line", class: "rail" }
      }
    ],
    ...overrides
  };
}

describe("nearby road capture", () => {
  it("observes loaded named roads and possible crossings near the exact selected coordinate", () => {
    const map = mapStub();
    const snapshots = captureRoadCandidates(
      map,
      "my-map",
      [point],
      true,
      "2026-12-12T00:00:00.000Z"
    );
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toMatchObject({
      mapId: "my-map",
      pointId: point.id,
      longitude: -85.6,
      latitude: 42.9,
      source: "OpenFreeMap / OpenMapTiles / OpenStreetMap contributors",
      coverage: "loaded-viewport-only",
      zoom: 16,
      capturedAt: "2026-12-12T00:00:00.000Z"
    });
    expect(snapshots[0].candidates.roads.map((road) => road.name)).toEqual([
      "Main Street",
      "Oak Avenue"
    ]);
    expect(snapshots[0].candidates.intersections).toEqual([
      expect.objectContaining({ roads: ["Main Street", "Oak Avenue"], gradeUnverified: true })
    ]);
  });

  it("does not infer empty results from an unsupported, loading, moving or distant view", () => {
    for (const map of [
      mapStub({ getZoom: () => 12 }),
      mapStub({ isStyleLoaded: () => false }),
      mapStub({ areTilesLoaded: () => false }),
      mapStub({ isMoving: () => true }),
      mapStub({ project: () => ({ x: -50, y: -50 }) }),
      mapStub({ getStyle: () => ({ layers: [], sources: {} }) })
    ])
      expect(captureRoadCandidates(map, "my-map", [point], true)).toEqual([]);
    expect(captureRoadCandidates(mapStub(), "my-map", [point], false)).toEqual([]);
  });

  it("queries only already loaded tiles and handles missing or broken sources without inventing candidates", () => {
    const query = vi.fn(() => {
      throw new Error("unavailable");
    });
    const map = mapStub({ querySourceFeatures: query });
    expect(captureRoadCandidates(map, "my-map", [point], true)).toEqual([]);
    expect(query).toHaveBeenCalledWith("openmaptiles", { sourceLayer: "transportation_name" });
  });

  it("captures only visible, valid point coordinates without querying unbounded point sets", () => {
    const points = Array.from({ length: 25 }, (_, index) => ({ ...point, id: `p${index}` }));
    points[2] = {
      ...point,
      id: "wrong-crs",
      modernLocation: { ...point.modernLocation, crs: "EPSG:3857" }
    };
    const snapshots = captureRoadCandidates(mapStub(), "my-map", points, true);
    expect(snapshots).toHaveLength(20);
    expect(snapshots.some((capture) => capture.pointId === "wrong-crs")).toBe(false);
  });

  it("reports a truncated partial result when a source feature exceeds scan limits", () => {
    const enormous = {
      type: "Feature",
      geometry: { type: "LineString", coordinates: Array.from({ length: 10002 }, () => [-84, 42]) },
      properties: { name: "Far road", class: "minor" }
    };
    const map = mapStub({ querySourceFeatures: () => [enormous] });
    const snapshots = captureRoadCandidates(map, "my-map", [point], true);
    expect(snapshots[0].candidates.truncated).toBe(true);
  });
});
