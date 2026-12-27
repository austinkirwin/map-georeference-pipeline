import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { prepareInitialContext } from "./prepare-initial-context.mjs";
import { prepareSameIssueReview } from "./update-review-issue.mjs";
import { loadIssueRevision } from "../src/lib/issueRevisionLoader";
import { previewManualRevision } from "../src/lib/manualRevisionImport";
import { analyzeGeoreference } from "../src/lib/georeference";
import { demoProject } from "../src/data/demoProject";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
function fixture() {
  const image = Buffer.alloc(24);
  Buffer.from("89504e470d0a1a0a", "hex").copy(image);
  image.write("IHDR", 12);
  image.writeUInt32BE(1000, 16);
  image.writeUInt32BE(800, 20);
  const manifest = {
    id: "sample-map",
    reviewImage: "review-copy.png",
    widthPx: 1000,
    heightPx: 800
  };
  const source = prepareInitialContext(
    manifest,
    image,
    "review-copy.png",
    12,
    "2026-01-01T00:00:00.000Z"
  );
  const pair = (id, role, x, y, longitude, latitude) => ({
    id,
    label: id,
    role,
    historicPixel: { x, y },
    modernLocation: { longitude, latitude, crs: "EPSG:4326" }
  });
  const revision = Buffer.from(
    JSON.stringify({
      format: "map-georeference-ai-revision",
      version: "1.0",
      status: "draft",
      mapId: manifest.id,
      imageSha256: sha(image),
      sourceSubmissionId: sha(source),
      round: 1,
      points: [],
      proposedPointSet: {
        mode: "replace",
        points: [
          pair("fit-1", "fit", 100, 100, -85.6, 42.9),
          pair("fit-2", "fit", 700, 100, -85.5, 42.9),
          pair("fit-3", "fit", 100, 600, -85.6, 42.8),
          pair("check-1", "check", 700, 600, -85.5, 42.8)
        ]
      }
    })
  );
  const issue = {
    number: 12,
    state: "open",
    updated_at: "2026-01-01T00:00:00Z",
    repository_url: "https://api.github.com/repos/owner/maps",
    title: "Map intake: sample-map",
    body: "Existing human notes.",
    labels: [{ name: "queued" }]
  };
  return { manifest, image, source, revision, issue };
}

describe("Codex-first same-Issue draft", () => {
  it("publishes an explicitly AI-origin source and loads it in the picker", async () => {
    const { source, revision, issue } = fixture();
    const result = prepareSameIssueReview({
      issue,
      issueNumber: 12,
      submissionBytes: source,
      revisionBytes: revision
    });
    expect(result.body).toContain("Existing human notes.");
    expect(result.body).toContain("not a human submission");
    expect(result.body).toContain("## AI review — draft 1");
    const files = await loadIssueRevision(
      { repository: "owner/maps", mapId: "sample-map", issueNumber: 12 },
      vi.fn().mockResolvedValue(globalThis.Response.json({ ...issue, body: result.body }))
    );
    expect(Buffer.from(files.sourceBytes)).toEqual(source);
    expect(Buffer.from(files.revisionBytes)).toEqual(revision);
    expect(files.currentSubmissionMatches).toBe(true);
    const preview = previewManualRevision({
      source: JSON.parse(source.toString()),
      sourceFileSha256: sha(source),
      imageSha256: JSON.parse(revision.toString()).imageSha256,
      revision: JSON.parse(revision.toString()),
      project: {
        ...demoProject,
        id: "sample-map",
        historicMap: { ...demoProject.historicMap, widthPx: 1000, heightPx: 800 }
      },
      issueNumber: 12,
      currentPoints: [],
      freshSession: true
    });
    expect(preview.sourceOrigin).toBe("codex-initial-context");
    expect(preview.baselinePoints).toEqual([]);
    expect(preview.candidatePoints.filter((point) => point.role === "check")).toHaveLength(1);
    const analysis = analyzeGeoreference(preview.candidatePoints, 1000, 800);
    expect(analysis.transform).not.toBeNull();
    expect(analysis.checkRmseMeters).toBeDefined();
  });

  it("rejects mismatched images and never overwrites a human submission", () => {
    const { source, revision, issue, image, manifest } = fixture();
    expect(() =>
      prepareInitialContext({ ...manifest, widthPx: 999 }, image, "review-copy.png", 12)
    ).toThrow(/dimensions/);
    expect(() =>
      prepareSameIssueReview({
        issue: { ...issue, labels: [{ name: "changes-requested" }] },
        issueNumber: 12,
        submissionBytes: source,
        revisionBytes: revision
      })
    ).toThrow(/queued Issue/);
    expect(() =>
      prepareSameIssueReview({
        issue: { ...issue, body: "<!-- georef-review-submission:start -->human" },
        issueNumber: 12,
        submissionBytes: source,
        revisionBytes: revision
      })
    ).toThrow();
  });
});
