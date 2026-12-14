import type { GroundControlPoint } from "../domain/types";
import type { RoadCandidateCapture } from "./roadCandidateCapture";

export interface RoadCaptureState {
  context: string;
  captures: RoadCandidateCapture[];
}

export interface RoadCaptureFingerprintEntry {
  longitude: number;
  latitude: number;
  fingerprint: string;
}

/** Forget map-level deduplication for moved or removed points. */
export function pruneRoadCaptureFingerprints(
  fingerprints: Map<string, RoadCaptureFingerprintEntry>,
  points: GroundControlPoint[]
): void {
  const pointsById = new Map(points.map((point) => [point.id, point]));
  for (const [id, entry] of fingerprints) {
    const point = pointsById.get(id);
    if (
      !point ||
      point.modernLocation.longitude !== entry.longitude ||
      point.modernLocation.latitude !== entry.latitude
    )
      fingerprints.delete(id);
  }
}

/** Discard old captures when their workspace or selected modern point changes. */
export function pruneRoadCaptureState(
  state: RoadCaptureState,
  context: string,
  points: GroundControlPoint[]
): RoadCaptureState {
  if (state.context !== context) return { context, captures: [] };
  const captures = state.captures.filter((capture) =>
    points.some(
      (point) =>
        point.id === capture.pointId &&
        point.modernLocation.longitude === capture.longitude &&
        point.modernLocation.latitude === capture.latitude
    )
  );
  return captures.length === state.captures.length ? state : { context, captures };
}

/** Reject a late capture for a point that has already moved or been removed. */
export function storeRoadCapture(
  state: RoadCaptureState,
  context: string,
  mapId: string,
  points: GroundControlPoint[],
  capture: RoadCandidateCapture,
  sourceContext: string
): RoadCaptureState {
  if (sourceContext !== context) return state;
  const current = pruneRoadCaptureState(state, context, points);
  if (
    capture.mapId !== mapId ||
    !points.some(
      (point) =>
        point.id === capture.pointId &&
        point.modernLocation.longitude === capture.longitude &&
        point.modernLocation.latitude === capture.latitude
    )
  )
    return current;
  const old = current.captures.find((item) => item.pointId === capture.pointId);
  if (old && JSON.stringify(old) === JSON.stringify(capture)) return current;
  return {
    context,
    captures: [...current.captures.filter((item) => item.pointId !== capture.pointId), capture]
  };
}

/** Compare evidence without treating observation time as a content change. */
export function roadCaptureFingerprint(capture: RoadCandidateCapture, context: string): string {
  return JSON.stringify([
    context,
    capture.mapId,
    capture.pointId,
    capture.longitude,
    capture.latitude,
    capture.source,
    capture.zoom,
    capture.coverage,
    capture.candidates
  ]);
}
