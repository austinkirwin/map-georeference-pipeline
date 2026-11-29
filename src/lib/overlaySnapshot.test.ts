import { describe, expect, it } from "vitest";
import type maplibregl from "maplibre-gl";
import { cleanAttributionUrl, createOverlaySnapshot, wrapText } from "./overlaySnapshot";

describe("overlay snapshot attribution", () => {
  it("wraps long attribution text without losing characters or clipping words", () => {
    const lines = wrapText("MapLibre | Example map | OpenStreetMap", 12, (text) => text.length);
    expect(lines).toEqual(["MapLibre |", "Example map", "|", "OpenStreetMa", "p"]);
    expect(lines.every((line) => line.length <= 12)).toBe(true);
  });

  it("removes query strings and fragments and refuses credential-bearing URLs", () => {
    expect(
      cleanAttributionUrl(
        "https://openstreetmap.org/copyright?ref=site#notice",
        "https://example.org/"
      )
    ).toBe("https://openstreetmap.org/copyright");
    expect(
      cleanAttributionUrl("https://user:pass@example.org/copyright", "https://example.org/")
    ).toBeUndefined();
    expect(
      cleanAttributionUrl("https://example.org/api-key/123", "https://example.org/")
    ).toBeUndefined();
    expect(cleanAttributionUrl("javascript:alert(1)", "https://example.org/")).toBeUndefined();
  });

  it("refuses to capture an unfinished map or a missing overlay", async () => {
    const container = {} as HTMLElement;
    const unfinishedMap = { loaded: () => false } as unknown as maplibregl.Map;
    await expect(
      createOverlaySnapshot(unfinishedMap, container, "layer", "source")
    ).rejects.toThrow(/finish loading/);

    const mapWithoutOverlay = {
      loaded: () => true,
      areTilesLoaded: () => true,
      isMoving: () => false,
      getLayer: () => undefined
    } as unknown as maplibregl.Map;
    await expect(
      createOverlaySnapshot(mapWithoutOverlay, container, "layer", "source")
    ).rejects.toThrow(/finish loading/);
  });
});
