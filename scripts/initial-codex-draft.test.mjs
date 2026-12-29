import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { prepareInitialContext } from "./prepare-initial-context.mjs";
import {
  prepareRepositoryReview,
  prepareSameIssueReview,
  publishRepositoryReview,
  reviewPublicationMode
} from "./update-review-issue.mjs";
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
  it("routes an initial draft to the shared repository without a human submission", () => {
    expect(
      reviewPublicationMode({
        initialContext: true,
        branchAccessible: true,
        legacyIssueBody: false,
        hasSubmission: false
      })
    ).toBe("repository");
    expect(() =>
      reviewPublicationMode({
        initialContext: true,
        branchAccessible: false,
        legacyIssueBody: false,
        hasSubmission: false
      })
    ).toThrow(/missing or inaccessible/);
    expect(
      reviewPublicationMode({
        initialContext: true,
        branchAccessible: false,
        legacyIssueBody: true,
        hasSubmission: false
      })
    ).toBe("legacy");
  });
  it("publishes an initial source inside the repository draft, without creating a human submission", () => {
    const { source, revision, issue } = fixture();
    let saved;
    let current = issue;
    const writeDraft = vi.fn((bytes) => {
      saved = { sha: "a".repeat(40), bytes };
    });
    const writeIssue = vi.fn((body) => {
      current = { ...current, body };
      return current;
    });
    const options = {
      issueNumber: 12,
      submissionBytes: source,
      revisionBytes: revision,
      readIssue: () => current,
      readSubmission: () => undefined,
      readDraft: () => saved,
      writeDraft,
      writeIssue
    };
    const result = publishRepositoryReview(options);
    expect(result.draftNumber).toBe(1);
    expect(Buffer.from(result.bundle.sourceBase64, "base64")).toEqual(source);
    expect(Buffer.from(result.bundle.revisionBase64, "base64")).toEqual(revision);
    expect(result.body).toContain("Existing human notes.");
    expect(result.body).not.toContain("georef-review-submission:start");
    expect(writeDraft).toHaveBeenCalledOnce();
    expect(publishRepositoryReview(options).unchanged).toBe(true);
    expect(writeDraft).toHaveBeenCalledOnce();
    current = { ...current, labels: [{ name: "needs-review" }] };
    expect(publishRepositoryReview(options).unchanged).toBe(true);
    expect(writeDraft).toHaveBeenCalledOnce();
    expect(() => publishRepositoryReview({ ...options, revisionBytes: Buffer.from("{}") })).toThrow(
      /queued Issue/
    );
  });

  it("refuses a first draft if a human submission exists or arrives during publication", () => {
    const { source, revision, issue } = fixture();
    const savedSubmission = { sha: "b".repeat(40), bytes: Buffer.from("human") };
    const writeDraft = vi.fn();
    const options = {
      issueNumber: 12,
      submissionBytes: source,
      revisionBytes: revision,
      readIssue: () => issue,
      readSubmission: () => savedSubmission,
      readDraft: () => undefined,
      writeDraft,
      writeIssue: () => issue
    };
    expect(() => publishRepositoryReview(options)).toThrow(/submission changed/);
    expect(writeDraft).not.toHaveBeenCalled();
    let calls = 0;
    let saved;
    const stableIssue = {
      ...issue,
      body: "## [Open Review Page](https://owner.github.io/maps/?map=sample-map&issue=12)\n\nExisting human notes."
    };
    expect(() =>
      publishRepositoryReview({
        ...options,
        readIssue: () => stableIssue,
        readSubmission: () => (++calls < 3 ? undefined : savedSubmission),
        readDraft: () => saved,
        writeDraft: (bytes) => {
          saved = { sha: "a".repeat(40), bytes };
        },
        writeIssue: (body) => ({ ...issue, body })
      })
    ).toThrow(/submission changed during publication/);
    calls = 0;
    expect(() =>
      publishRepositoryReview({
        ...options,
        readSubmission: () => (++calls === 1 ? undefined : savedSubmission)
      })
    ).toThrow(/changed during preparation/);
    expect(writeDraft).not.toHaveBeenCalled();
    expect(() =>
      prepareRepositoryReview({
        issue: { ...issue, body: "<!-- georef-review-submission:start -->human" },
        issueNumber: 12,
        submissionBytes: source,
        revisionBytes: revision
      })
    ).toThrow(/without a human or legacy submission/);
    expect(() =>
      prepareRepositoryReview({
        issue: { ...issue, labels: [{ name: "changes-requested" }] },
        issueNumber: 12,
        submissionBytes: source,
        revisionBytes: revision
      })
    ).toThrow(/queued Issue/);
  });

  it("allows an unchanged oversized Issue while refusing an oversized Issue update", () => {
    const { source, revision, issue } = fixture();
    const link = "## [Open Review Page](https://owner.github.io/maps/?map=sample-map&issue=12)";
    const existing = { ...issue, body: `${link}\n\n${"x".repeat(61000)}` };
    expect(
      prepareRepositoryReview({
        issue: existing,
        issueNumber: 12,
        submissionBytes: source,
        revisionBytes: revision
      }).body
    ).toBe(existing.body);
    expect(() =>
      prepareRepositoryReview({
        issue: { ...issue, body: "x".repeat(61000) },
        issueNumber: 12,
        submissionBytes: source,
        revisionBytes: revision
      })
    ).toThrow(/60 KB/);
  });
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
      vi.fn(async (url) =>
        String(url).includes("/branches/")
          ? new globalThis.Response(null, { status: 404 })
          : globalThis.Response.json({ ...issue, body: result.body })
      )
    );
    expect(Buffer.from(files.sourceBytes)).toEqual(source);
    expect(Buffer.from(files.revisionBytes)).toEqual(revision);
    // An inaccessible or missing data branch leaves freshness unverified.
    expect(files.currentSubmissionMatches).toBe(false);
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
