import { describe, expect, it, vi } from "vitest";
import type maplibregl from "maplibre-gl";
import {
  cameraForMap,
  modernMapClickAction,
  syncHistoricOverlayCoordinates
} from "./ModernMapPane";
import type { HistoricOverlayCorners } from "../lib/historicOverlay";

describe("combined map interactions", () => {
  it("restores the saved map viewport only when the map identity matches", () => {
    const camera = {
      mapId: "map-one",
      center: [-85.6, 42.9] as [number, number],
      zoom: 13,
      bearing: 15,
      pitch: 20
    };
    expect(cameraForMap(camera, "map-one")).toEqual(camera);
    expect(cameraForMap(camera, "map-two")).toBeUndefined();
    expect(cameraForMap(camera, undefined)).toBeUndefined();
    expect(cameraForMap(undefined, "map-one")).toBeUndefined();
  });
  it("prioritizes an explicitly pending point over suggestion placement", () => {
    const state = {
      comparisonMode: true,
      showOverlay: true,
      allowMapPick: true,
      placingSuggestion: true,
      markerHit: true
    };
    expect(modernMapClickAction(state)).toBe("point");
    expect(modernMapClickAction({ ...state, allowMapPick: false })).toBe("suggestion");
    expect(modernMapClickAction({ ...state, allowMapPick: false, placingSuggestion: false })).toBe(
      "none"
    );
  });

  it("preserves ordinary modern-map selection behavior", () => {
    const state = {
      comparisonMode: false,
      showOverlay: false,
      allowMapPick: true,
      placingSuggestion: false,
      markerHit: false
    };
    expect(modernMapClickAction(state)).toBe("point");
    expect(modernMapClickAction({ ...state, markerHit: true })).toBe("none");
    expect(modernMapClickAction({ ...state, allowMapPick: false })).toBe("none");
  });

  it("updates existing overlay coordinates without recreating or moving the map", () => {
    const coordinates: HistoricOverlayCorners = [
      [-85.7, 43],
      [-85.6, 43],
      [-85.6, 42.9],
      [-85.7, 42.9]
    ];
    const source = { setCoordinates: vi.fn() };
    const map = {
      style: {},
      getSource: vi.fn(() => source),
      jumpTo: vi.fn(),
      remove: vi.fn()
    };
    syncHistoricOverlayCoordinates(map as unknown as maplibregl.Map, coordinates);
    expect(map.getSource).toHaveBeenCalledWith("historical-overlay");
    expect(source.setCoordinates).toHaveBeenCalledWith(coordinates);
    expect(map.jumpTo).not.toHaveBeenCalled();
    expect(map.remove).not.toHaveBeenCalled();
    expect(() => syncHistoricOverlayCoordinates(undefined, coordinates)).not.toThrow();
    expect(() =>
      syncHistoricOverlayCoordinates(
        { style: {}, getSource: () => undefined } as unknown as maplibregl.Map,
        coordinates
      )
    ).not.toThrow();
  });
});
