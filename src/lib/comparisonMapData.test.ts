import { describe, expect, it } from "vitest";
import { comparisonGeoJson } from "./comparisonMapData";
import type { ResidualVector } from "./residualVectors";

const fit: ResidualVector = {
  id: "fit-1",
  label: "First intersection",
  role: "fit",
  predicted: [-85.6, 42.9],
  observed: [-85.59, 42.91],
  dxProjectedMeters: 100,
  dyProjectedMeters: 200,
  residualProjectedMeters: Math.hypot(100, 200)
};

describe("comparisonGeoJson", () => {
  it("uses predicted-to-observed geometry with role and selected metadata", () => {
    const result = comparisonGeoJson([fit], fit.id);
    expect(result).toEqual({
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: { id: fit.id, label: fit.label, role: "fit", selected: true },
          geometry: { type: "LineString", coordinates: [fit.predicted, fit.observed] }
        },
        {
          type: "Feature",
          properties: { id: fit.id, label: fit.label, role: "fit", selected: true },
          geometry: { type: "Point", coordinates: fit.predicted }
        }
      ]
    });
  });

  it("retains zero-length residuals and the independent check role", () => {
    const check: ResidualVector = {
      ...fit,
      id: "check-1",
      role: "check",
      observed: [...fit.predicted],
      dxProjectedMeters: 0,
      dyProjectedMeters: 0,
      residualProjectedMeters: 0
    };
    const result = comparisonGeoJson([check]);
    expect(result.features).toHaveLength(2);
    expect(result.features[0].properties).toMatchObject({ role: "check", selected: false });
    expect(result.features[0].geometry).toEqual({
      type: "LineString",
      coordinates: [check.predicted, check.predicted]
    });
    expect(result.features[1].geometry).toEqual({ type: "Point", coordinates: check.predicted });
  });

  it("omits non-finite, out-of-range, and world-spanning lines", () => {
    const invalid: ResidualVector[] = [
      { ...fit, id: "nan", predicted: [Number.NaN, 42.9] },
      { ...fit, id: "infinite", observed: [-85.6, Number.POSITIVE_INFINITY] },
      { ...fit, id: "latitude", observed: [-85.6, 86] },
      { ...fit, id: "longitude", predicted: [181, 42.9] },
      { ...fit, id: "dateline", predicted: [179, 0], observed: [-179, 0] }
    ];
    expect(comparisonGeoJson(invalid).features).toEqual([]);
  });
});
