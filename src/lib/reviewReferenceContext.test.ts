import { describe, expect, it } from "vitest";
import { demoProject } from "../data/demoProject";
import { analyzeGeoreference } from "./georeference";
import type { RoadCandidateCapture } from "./roadCandidateCapture";
import { buildReviewSubmission } from "./reviewSubmission";
import { buildReviewIssueBody } from "./issueReviewSection";

const points = demoProject.controlPoints;
const analysis = analyzeGeoreference(points, 4000, 3000);
const capture = (point = points[0]): RoadCandidateCapture => ({
  mapId: demoProject.id,
  pointId: point.id,
  longitude: point.modernLocation.longitude,
  latitude: point.modernLocation.latitude,
  capturedAt: "2026-01-02T03:04:05Z",
  source: "OpenFreeMap / OpenMapTiles / OpenStreetMap contributors",
  coverage: "loaded-viewport-only",
  zoom: 15,
  candidates: {
    roads: [
      { name: "Main token=secret", distanceMeters: 2, nearest: { ...point.modernLocation } },
      { name: "Oak <script>", distanceMeters: 3, nearest: { ...point.modernLocation } }
    ],
    intersections: [
      {
        roads: ["Main", "Oak"],
        distanceMeters: 4,
        location: { ...point.modernLocation },
        gradeUnverified: true
      }
    ],
    truncated: false
  }
});

function submission(roadCandidateCaptures?: RoadCandidateCapture[]) {
  return buildReviewSubmission({
    project: demoProject,
    points,
    analysis,
    issueNumber: 12,
    round: 1,
    image: { kind: "repository-review-copy", sha256: "a".repeat(64) },
    roadCandidateCaptures,
    createdAt: "2026-01-01T00:00:00Z"
  });
}

describe("review reference handoff", () => {
  it("keeps legacy drafts compatible while explicitly reporting absent captures", () => {
    expect(submission()).not.toHaveProperty("referenceContext");
    const context = submission([]).referenceContext!;
    expect(context.source).toBeNull();
    expect(context.points).toHaveLength(points.length);
    expect(context.points.every((point) => point.status === "unavailable")).toBe(true);
  });

  it("includes bounded, attributed candidates only for the matching map, ID and coordinates", () => {
    const first = capture();
    const stale = { ...capture(points[1]), longitude: points[1].modernLocation.longitude + 0.1 };
    const wrongMap = { ...capture(points[2]), mapId: "other-map" };
    const context = submission([first, stale, wrongMap]).referenceContext!;
    expect(context.points[0]).toMatchObject({
      pointId: points[0].id,
      status: "available",
      roads: [expect.objectContaining({ name: "Main token=[redacted]" }), expect.anything()],
      intersections: [{ gradeUnverified: true }]
    });
    expect(context.points[1]).toMatchObject({ status: "unavailable", reason: "not-captured" });
    expect(context.points[2]).toMatchObject({ status: "unavailable", reason: "not-captured" });
    expect(context).toMatchObject({
      attributionUrl: "https://www.openstreetmap.org/copyright",
      licenseUrl: "https://opendatacommons.org/licenses/odbl/1-0/"
    });
    expect(JSON.stringify(context)).not.toContain("token=secret");
    const body = buildReviewIssueBody("", submission([first]), "T".repeat(24));
    expect(body).toContain("Modern reference candidates");
    expect(body).toContain("https://www.openstreetmap.org/copyright");
    expect(body).toContain("https://opendatacommons.org/licenses/odbl/1-0/");
    expect(body).toContain("&lt;script&gt;");
    expect(body).toContain("Geometric crossings may not be road intersections");
  });

  it("bounds candidate counts and marks coverage omitted by the size limit", () => {
    const manyPoints = Array.from({ length: 21 }, (_, index) => ({
      ...points[0],
      id: `gcp-${index}`
    }));
    const captures = manyPoints.map(capture);
    captures[0].candidates.roads = Array.from({ length: 5 }, (_, index) => ({
      name: `Road ${index}`,
      distanceMeters: index,
      nearest: { longitude: captures[0].longitude, latitude: captures[0].latitude }
    }));
    const result = buildReviewSubmission({
      project: demoProject,
      points: manyPoints,
      analysis,
      issueNumber: 12,
      round: 1,
      image: { kind: "repository-review-copy" },
      roadCandidateCaptures: captures
    });
    const context = result.referenceContext!;
    expect(context.points).toHaveLength(21);
    expect(context.points[0]).toMatchObject({
      status: "available",
      truncated: true,
      roads: [{ name: "Road 0" }, { name: "Road 1" }, { name: "Road 2" }]
    });
    expect(context.points[20]).toMatchObject({ status: "unavailable", reason: "size-limit" });
  });
});
