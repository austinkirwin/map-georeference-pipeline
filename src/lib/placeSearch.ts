export interface PlaceCandidate {
  label: string;
  longitude: number;
  latitude: number;
}

/** Treat a third-party geocoder response as untrusted and retain only usable places. */
export function parsePlaceCandidates(value: unknown): PlaceCandidate[] {
  if (
    !value ||
    typeof value !== "object" ||
    !("features" in value) ||
    !Array.isArray(value.features)
  )
    return [];
  return value.features.slice(0, 5).flatMap((feature: unknown) => {
    if (
      !feature ||
      typeof feature !== "object" ||
      !("geometry" in feature) ||
      !("properties" in feature)
    )
      return [];
    const geometry = feature.geometry;
    const properties = feature.properties;
    if (
      !geometry ||
      typeof geometry !== "object" ||
      !("coordinates" in geometry) ||
      !Array.isArray(geometry.coordinates) ||
      !properties ||
      typeof properties !== "object"
    )
      return [];
    const [longitude, latitude] = geometry.coordinates;
    if (
      typeof longitude !== "number" ||
      typeof latitude !== "number" ||
      !Number.isFinite(longitude) ||
      !Number.isFinite(latitude) ||
      Math.abs(longitude) > 180 ||
      Math.abs(latitude) > 85.0511287798
    )
      return [];
    const fields = ["name", "city", "county", "state", "country"];
    const labels = fields.flatMap((field) => {
      const part = (properties as Record<string, unknown>)[field];
      return typeof part === "string" && part.trim() ? [part.trim().slice(0, 150)] : [];
    });
    if (!labels.length) return [];
    return [{ label: [...new Set(labels)].join(", "), longitude, latitude }];
  });
}
