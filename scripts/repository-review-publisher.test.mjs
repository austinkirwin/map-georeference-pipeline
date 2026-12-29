import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { demoProject } from "../src/data/demoProject";
import { analyzeGeoreference } from "../src/lib/georeference";
import { buildReviewSubmission } from "../src/lib/reviewSubmission";
import { buildReviewIssueBody } from "../src/lib/issueReviewSection";
import {
  prepareRepositoryReview,
  prepareSameIssueReview,
  publishRepositoryReview,
  requireLegacyReviewConsent
} from "./update-review-issue.mjs";

function fixture() {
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
      aiNote: "Needs human review.",
      points: []
    })
  );
  const issue = {
    number: 12,
    state: "open",
    updated_at: "2026-01-01T00:00:00Z",
    repository_url: "https://api.github.com/repos/owner/maps",
    title: `Map intake: ${submission.mapId}`,
    body: buildReviewIssueBody("Keep my notes.", submission, "t".repeat(24)),
    labels: [{ name: "changes-requested" }]
  };
  return { submission, source, revision, issue };
}

describe("repository AI review publication", () => {
  it("never silently falls back when the review branch is inaccessible", () => {
    expect(() =>
      requireLegacyReviewConsent({
        initialContext: true,
        branchAccessible: false,
        legacyIssueBody: false
      })
    ).toThrow(/missing or inaccessible/);
    expect(() =>
      requireLegacyReviewConsent({
        initialContext: false,
        branchAccessible: false,
        legacyIssueBody: false
      })
    ).toThrow(/missing or inaccessible/);
    expect(() =>
      requireLegacyReviewConsent({
        initialContext: true,
        branchAccessible: true,
        legacyIssueBody: false
      })
    ).not.toThrow();
    expect(() =>
      requireLegacyReviewConsent({
        initialContext: false,
        branchAccessible: true,
        legacyIssueBody: false
      })
    ).toThrow(/legacy-issue-body/);
    expect(() =>
      requireLegacyReviewConsent({
        initialContext: true,
        branchAccessible: false,
        legacyIssueBody: true
      })
    ).not.toThrow();
  });
  it("migrates only an unmodified legacy draft, preserves notes and counts", () => {
    const { source, revision, issue } = fixture();
    const old = prepareSameIssueReview({
      issue,
      issueNumber: 12,
      submissionBytes: source,
      revisionBytes: revision
    });
    const migrated = prepareRepositoryReview({
      issue: { ...issue, body: old.body },
      issueNumber: 12,
      submissionBytes: source,
      revisionBytes: revision
    });
    expect(migrated.draftNumber).toBe(1);
    expect(migrated.body).toContain("Keep my notes.");
    expect(migrated.body).toContain("georef-review-submission:start");
    expect(migrated.body).not.toContain("georef-ai-drafts:start");
    expect(migrated.body.startsWith("## [Open Review Page](https://owner.github.io/maps/")).toBe(
      true
    );
    expect(Buffer.from(migrated.bundle.revisionBase64, "base64")).toEqual(revision);
    expect(() =>
      prepareRepositoryReview({
        issue: { ...issue, body: old.body.replace("Needs human review.", "Edited by a reviewer.") },
        issueNumber: 12,
        submissionBytes: source,
        revisionBytes: revision
      })
    ).toThrow(/edited/);
  });
  it("checks concurrent edits, confirms file before changing Issue, and reports partial failures", () => {
    const { source, revision, issue } = fixture();
    let saved;
    let current = issue;
    const writeDraft = vi.fn((bytes) => {
      saved = { sha: "b".repeat(40), bytes };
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
      readSubmission: () => ({ sha: "a".repeat(40), bytes: source }),
      readDraft: () => saved,
      writeDraft,
      writeIssue
    };
    expect(publishRepositoryReview(options).draftNumber).toBe(1);
    expect(writeDraft).toHaveBeenCalledOnce();
    expect(writeIssue).toHaveBeenCalledOnce();
    expect(publishRepositoryReview(options).unchanged).toBe(true);
    expect(() =>
      publishRepositoryReview({
        ...options,
        readSubmission: () => ({ sha: "a".repeat(40), bytes: Buffer.from("wrong") })
      })
    ).toThrow(/submission changed/);
    const failed = {
      ...options,
      readDraft: () => undefined,
      writeDraft: () => {
        throw new Error();
      }
    };
    expect(() => publishRepositoryReview(failed)).toThrow(/could not be confirmed/);
  });

  it("reports when the file was saved but legacy Issue cleanup fails", () => {
    const { source, revision, issue } = fixture();
    let saved;
    const options = {
      issueNumber: 12,
      submissionBytes: source,
      revisionBytes: revision,
      readIssue: () => issue,
      readSubmission: () => ({ sha: "a".repeat(40), bytes: source }),
      readDraft: () => saved,
      writeDraft: (bytes) => {
        saved = { sha: "b".repeat(40), bytes };
      },
      writeIssue: () => {
        throw new Error("network");
      }
    };
    expect(() => publishRepositoryReview(options)).toThrow(/AI draft was saved.*Issue update/);
    expect(saved.bytes.length).toBeGreaterThan(0);
  });

  it("refuses stale submissions before writing a draft", () => {
    const { source, revision, issue } = fixture();
    let reads = 0;
    const writeDraft = vi.fn();
    expect(() =>
      publishRepositoryReview({
        issueNumber: 12,
        submissionBytes: source,
        revisionBytes: revision,
        readIssue: () => issue,
        readSubmission: () => ({ sha: (++reads === 1 ? "a" : "b").repeat(40), bytes: source }),
        readDraft: () => undefined,
        writeDraft,
        writeIssue: () => issue
      })
    ).toThrow(/changed during preparation/);
    expect(writeDraft).not.toHaveBeenCalled();
  });
});
