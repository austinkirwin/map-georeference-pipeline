import { describe, expect, it } from "vitest";
import { parsePlaceCandidates } from "./placeSearch";

describe("place search candidates", () => {
  it("returns named locations within the web map bounds", () => {
    expect(
      parsePlaceCandidates({
        features: [
          {
            geometry: { coordinates: [-85.59, 42.87] },
            properties: {
              name: "Kentwood",
              city: "Kentwood",
              state: "Michigan",
              country: "United States"
            }
          },
          { geometry: { coordinates: [200, 42] }, properties: { name: "Invalid" } },
          { geometry: { coordinates: [-85, 89] }, properties: { name: "Out of projection" } },
          { geometry: { coordinates: [-85, 42] }, properties: {} }
        ]
      })
    ).toEqual([{ label: "Kentwood, Michigan, United States", longitude: -85.59, latitude: 42.87 }]);
  });

  it("ignores malformed responses", () => {
    expect(
      parsePlaceCandidates({ features: [null, {}, { geometry: {}, properties: {} }] })
    ).toEqual([]);
    expect(parsePlaceCandidates(null)).toEqual([]);
  });
});
