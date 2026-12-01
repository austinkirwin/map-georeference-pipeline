import type { ResidualVector } from "./residualVectors";

/** Build true-scale predicted-to-observed lines and predicted-position markers. */
export function comparisonGeoJson(
  vectors: ResidualVector[],
  selectedId?: string,
  movingHistoricId?: string
) {
  const safeVectors = vectors.filter(
    (vector) =>
      vector.predicted.every(Number.isFinite) &&
      vector.observed.every(Number.isFinite) &&
      Math.abs(vector.predicted[0]) <= 180 &&
      Math.abs(vector.observed[0]) <= 180 &&
      Math.abs(vector.predicted[1]) <= 85.0511287798 &&
      Math.abs(vector.observed[1]) <= 85.0511287798 &&
      Math.abs(vector.predicted[0] - vector.observed[0]) <= 180
  );
  return {
    type: "FeatureCollection" as const,
    features: safeVectors.flatMap((vector) => {
      const properties = {
        id: vector.id,
        label: vector.label,
        role: vector.role,
        selected: vector.id === selectedId,
        ...(movingHistoricId ? { moving: vector.id === movingHistoricId } : {})
      };
      return [
        {
          type: "Feature" as const,
          properties,
          geometry: {
            type: "LineString" as const,
            coordinates: [vector.predicted, vector.observed]
          }
        },
        {
          type: "Feature" as const,
          properties,
          geometry: { type: "Point" as const, coordinates: vector.predicted }
        }
      ];
    })
  };
}
