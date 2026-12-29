import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { demoProject } from "../src/data/demoProject";
import { analyzeGeoreference } from "../src/lib/georeference";
import { loadIssueRevision } from "../src/lib/issueRevisionLoader";
import { buildReviewSubmission } from "../src/lib/reviewSubmission";
import { prepareRepositoryReview } from "./update-review-issue.mjs";

describe("repository AI review to Page integration", () => {
  it("loads the exact publisher-generated source and revision, and detects newer reviewer work", async () => {
    const submission = buildReviewSubmission({
      project: demoProject,
      points: demoProject.controlPoints,
      analysis: analyzeGeoreference(
        demoProject.controlPoints,
        demoProject.historicMap.widthPx,
        demoProject.historicMap.heightPx
      ),
      issueNumber: 12,
      round: 1,
      image: { kind: "repository-review-copy", sha256: "a".repeat(64) },
      createdAt: "2026-01-01T00:00:00.000Z"
    });
    const source = Buffer.from(JSON.stringify(submission, null, 2));
    const revision = Buffer.from(
      JSON.stringify({
        format: "map-georeference-ai-revision",
        version: "1.0",
        status: "draft",
        mapId: submission.mapId,
        imageSha256: "a".repeat(64),
        sourceSubmissionId: createHash("sha256").update(source).digest("hex"),
        round: 1,
        aiNote: "Check the street crossing.",
        points: []
      })
    );
    const issue = {
      number: 12,
      state: "open",
      updated_at: "2026-01-01T00:00:00Z",
      repository_url: "https://api.github.com/repos/owner/maps",
      title: `Map intake: ${submission.mapId}`,
      body: "Existing notes.",
      labels: [{ name: "changes-requested" }]
    };
    const published = prepareRepositoryReview({
      issue,
      issueNumber: 12,
      submissionBytes: source,
      revisionBytes: revision
    });
    let currentSource = source;
    const contentResponse = (bytes) =>
      globalThis.Response.json({
        type: "file",
        sha: "b".repeat(40),
        encoding: "base64",
        size: bytes.length,
        content: bytes.toString("base64")
      });
    const fetcher = vi.fn(async (input) => {
      const url = String(input);
      if (url.endsWith("/issues/12"))
        return globalThis.Response.json({ ...issue, body: published.body });
      if (url.endsWith("/branches/georeference-review-data")) return globalThis.Response.json({});
      if (url.includes("/submission.json?")) return contentResponse(currentSource);
      if (url.includes("/ai-draft.json?"))
        return contentResponse(Buffer.from(JSON.stringify(published.bundle)));
      throw new Error(`Unexpected URL: ${url}`);
    });
    const request = { repository: "owner/maps", mapId: submission.mapId, issueNumber: 12 };
    const first = await loadIssueRevision(request, fetcher);
    expect(Buffer.from(first.sourceBytes)).toEqual(source);
    expect(Buffer.from(first.revisionBytes)).toEqual(revision);
    expect(first.currentSubmissionMatches).toBe(true);
    currentSource = Buffer.from(JSON.stringify({ ...submission, round: 2 }, null, 2));
    const later = await loadIssueRevision(request, fetcher);
    expect(later.currentSubmissionMatches).toBe(false);
  });
});
