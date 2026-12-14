import { describe, expect, it } from "vitest";
import { demoProject } from "../data/demoProject";
import type { RoadCandidateCapture } from "./roadCandidateCapture";
import {
  pruneRoadCaptureFingerprints,
  pruneRoadCaptureState,
  roadCaptureFingerprint,
  storeRoadCapture
} from "./roadCaptureState";

const original = demoProject.controlPoints[0];
const capture: RoadCandidateCapture = {
  mapId: demoProject.id,
  pointId: original.id,
  longitude: original.modernLocation.longitude,
  latitude: original.modernLocation.latitude,
  capturedAt: "2026-12-12T12:00:00.000Z",
  source: "OpenFreeMap / OpenMapTiles / OpenStreetMap contributors",
  zoom: 15,
  coverage: "loaded-viewport-only",
  candidates: { roads: [], intersections: [], truncated: false }
};

describe("road-candidate capture state", () => {
  it("permanently discards a capture when the point moves, even if it later moves back", () => {
    const state = { context: "map/issue-1", captures: [capture] };
    const moved = {
      ...original,
      modernLocation: {
        ...original.modernLocation,
        latitude: original.modernLocation.latitude + 0.001
      }
    };
    const pruned = pruneRoadCaptureState(state, state.context, [moved]);
    expect(pruned.captures).toEqual([]);
    expect(pruneRoadCaptureState(pruned, state.context, [original]).captures).toEqual([]);
    expect(
      storeRoadCapture(pruned, state.context, demoProject.id, [moved], capture, state.context)
    ).toEqual(pruned);
    const fingerprints = new Map([
      [
        capture.pointId,
        { longitude: capture.longitude, latitude: capture.latitude, fingerprint: "old" }
      ]
    ]);
    pruneRoadCaptureFingerprints(fingerprints, [moved]);
    expect(fingerprints.has(capture.pointId)).toBe(false);
    pruneRoadCaptureFingerprints(fingerprints, [original]);
    expect(fingerprints.has(capture.pointId)).toBe(false);
  });

  it("clears captures on a workspace change and ignores a late callback from the old context", () => {
    const before = { context: "map/issue-1", captures: [capture] };
    const after = pruneRoadCaptureState(before, "map/issue-2", [original]);
    expect(after.captures).toEqual([]);
    expect(
      storeRoadCapture(after, "map/issue-2", demoProject.id, [original], capture, "map/issue-1")
    ).toBe(after);
    expect(
      storeRoadCapture(after, "map/issue-2", demoProject.id, [original], capture, "map/issue-2")
        .captures
    ).toEqual([capture]);
  });

  it("distinguishes map-view context while ignoring collection time for deduplication", () => {
    expect(roadCaptureFingerprint(capture, "issue-1")).not.toBe(
      roadCaptureFingerprint(capture, "issue-2")
    );
    expect(roadCaptureFingerprint(capture, "issue-1")).toBe(
      roadCaptureFingerprint({ ...capture, capturedAt: "2026-12-13T12:00:00.000Z" }, "issue-1")
    );
  });
});
