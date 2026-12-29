import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { demoProject } from "../src/data/demoProject";
import { analyzeGeoreference } from "../src/lib/georeference";
import { loadIssueRevision } from "../src/lib/issueRevisionLoader";
import { previewManualRevision } from "../src/lib/manualRevisionImport";
import { buildReviewSubmission } from "../src/lib/reviewSubmission";
import { prepareInitialContext } from "./prepare-initial-context.mjs";
import { prepareRepositoryReview } from "./update-review-issue.mjs";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

describe("initial repository draft to Page integration", () => {
  it("loads publisher-produced initial points, allows a draft preview, and detects a later submission", async () => {
    const image = Buffer.alloc(24);
    Buffer.from("89504e470d0a1a0a", "hex").copy(image);
    image.write("IHDR", 12);
    image.writeUInt32BE(demoProject.historicMap.widthPx, 16);
    image.writeUInt32BE(demoProject.historicMap.heightPx, 20);
    const source = prepareInitialContext(
      {
        id: demoProject.id,
        reviewImage: "review-copy.png",
        widthPx: demoProject.historicMap.widthPx,
        heightPx: demoProject.historicMap.heightPx
      },
      image,
      "review-copy.png",
      12,
      "2026-01-01T00:00:00Z"
    );
    const points = demoProject.controlPoints.slice(0, 4).map((point) => ({
      id: point.id,
      label: point.label,
      role: point.role,
      historicPixel: point.historicPixel,
      modernLocation: point.modernLocation
    }));
    const revision = Buffer.from(
      JSON.stringify({
        format: "map-georeference-ai-revision",
        version: "1.0",
        status: "draft",
        mapId: demoProject.id,
        imageSha256: sha(image),
        sourceSubmissionId: sha(source),
        round: 1,
        points: [],
        proposedPointSet: { mode: "replace", points }
      })
    );
    const issue = {
      number: 12,
      state: "open",
      updated_at: "2026-01-01T00:00:00Z",
      repository_url: "https://api.github.com/repos/owner/maps",
      title: `Map intake: ${demoProject.id}`,
      body: "Existing notes.",
      labels: [{ name: "queued" }]
    };
    const draft = prepareRepositoryReview({
      issue,
      issueNumber: 12,
      submissionBytes: source,
      revisionBytes: revision
    });
    let humanSubmission;
    const response = (bytes) =>
      globalThis.Response.json({
        type: "file",
        sha: "a".repeat(40),
        encoding: "base64",
        size: bytes.length,
        content: bytes.toString("base64")
      });
    const fetcher = vi.fn(async (input) => {
      const url = String(input);
      if (url.endsWith("/issues/12"))
        return globalThis.Response.json({ ...issue, body: draft.body });
      if (url.endsWith("/branches/georeference-review-data")) return globalThis.Response.json({});
      if (url.includes("/ai-draft.json?")) return response(draft.bytes);
      if (url.includes("/submission.json?"))
        return humanSubmission
          ? response(humanSubmission)
          : new globalThis.Response(null, { status: 404 });
      throw new Error(`Unexpected URL: ${url}`);
    });
    const request = { repository: "owner/maps", mapId: demoProject.id, issueNumber: 12 };
    const loaded = await loadIssueRevision(request, fetcher);
    expect(Buffer.from(loaded.sourceBytes)).toEqual(source);
    expect(Buffer.from(loaded.revisionBytes)).toEqual(revision);
    expect(loaded.currentSubmissionMatches).toBe(true);
    const preview = previewManualRevision({
      source: JSON.parse(source.toString("utf8")),
      sourceFileSha256: sha(source),
      imageSha256: sha(image),
      revision: JSON.parse(revision.toString("utf8")),
      project: demoProject,
      issueNumber: 12,
      currentPoints: [],
      freshSession: true
    });
    expect(preview.candidatePoints).toHaveLength(points.length);
    humanSubmission = Buffer.from(
      JSON.stringify(
        buildReviewSubmission({
          project: demoProject,
          points: demoProject.controlPoints,
          analysis: analyzeGeoreference(demoProject.controlPoints, 4000, 3000),
          issueNumber: 12,
          round: 2,
          image: { kind: "repository-review-copy", sha256: sha(image) }
        })
      )
    );
    expect((await loadIssueRevision(request, fetcher)).currentSubmissionMatches).toBe(false);
  });
});
