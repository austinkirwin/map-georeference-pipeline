import type { AffineTransform } from "./georeference";
import { historicPixelFromMapCoordinate } from "./inverseAffine";

/** Locate a modern WGS84 coordinate on the full image using the provisional fit. */
export function mapCoordinateLookup(
  latitudeText: string,
  longitudeText: string,
  transform: AffineTransform | undefined,
  width: number,
  height: number
) {
  if (!latitudeText.trim() || !longitudeText.trim()) {
    return { ok: false as const, reason: "invalid-location" as const };
  }
  const latitude = Number(latitudeText);
  const longitude = Number(longitudeText);
  return historicPixelFromMapCoordinate(
    transform,
    { latitude, longitude, crs: "EPSG:4326" },
    width,
    height
  );
}
