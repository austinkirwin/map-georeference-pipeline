import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { demoProject } from "../src/data/demoProject";
import { analyzeGeoreference } from "../src/lib/georeference";
import { buildReviewSubmission } from "../src/lib/reviewSubmission";
import { buildReviewIssueBody } from "../src/lib/issueReviewSection";
import { loadIssueRevision } from "../src/lib/issueRevisionLoader";
import { prepareSameIssueReview, publishSameIssueReview } from "./update-review-issue.mjs";

const token = "t".repeat(24);
const sha = (value) => createHash("sha256").update(value).digest("hex");
function fixture(round = 1) {
  const submission = buildReviewSubmission({
    project: demoProject,
    points: demoProject.controlPoints,
    analysis: analyzeGeoreference(
      demoProject.controlPoints,
      demoProject.historicMap.widthPx,
      demoProject.historicMap.heightPx
    ),
    issueNumber: 12,
    round,
    image: { kind: "repository-review-copy", sha256: "a".repeat(64) },
    createdAt: `2026-01-0${round}T00:00:00.000Z`
  });
  const source = Buffer.from(JSON.stringify(submission, null, 2));
  const revision = Buffer.from(
    JSON.stringify({
      format: "map-georeference-ai-revision",
      version: "1.0",
      status: "draft",
      mapId: submission.mapId,
      imageSha256: "a".repeat(64),
      sourceSubmissionId: sha(source),
      round,
      aiNote: `Draft ${round} needs human review.`,
      points: []
    })
  );
  return { submission, source, revision };
}

function issueFor(submission) {
  return {
    number: 12,
    state: "open",
    updated_at: "2026-01-01T00:00:00Z",
    repository_url: "https://api.github.com/repos/owner/maps",
    title: `Map intake: ${submission.mapId}`,
    body: buildReviewIssueBody("A user's original details.", submission, token),
    labels: [{ name: "changes-requested" }]
  };
}

describe("same-Issue AI review drafts", () => {
  it("preserves the existing Issue and loads exact source and revision bytes in the picker", async () => {
    const { submission, source, revision } = fixture();
    const issue = issueFor(submission);
    const result = prepareSameIssueReview({
      issue,
      issueNumber: 12,
      submissionBytes: source,
      revisionBytes: revision
    });
    expect(result).toMatchObject({ draftNumber: 1, unchanged: false });
    expect(result.body.startsWith(issue.body)).toBe(true);
    expect(result.body).toContain("## AI review — draft 1");
    expect(result.body.match(/<!-- georef-ai-revision-bundle:start -->/g)).toHaveLength(1);
    const fetcher = vi
      .fn()
      .mockResolvedValue(globalThis.Response.json({ ...issue, body: result.body }));
    const files = await loadIssueRevision(
      { repository: "owner/maps", mapId: submission.mapId, issueNumber: 12 },
      fetcher
    );
    expect(Buffer.from(files.sourceBytes)).toEqual(source);
    expect(Buffer.from(files.revisionBytes)).toEqual(revision);
    expect(files.sourceIssueNumber).toBe(12);
    expect(files.reviewIssueNumber).toBe(12);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("does not increment the count on retries and preserves previous exact bytes on a new draft", () => {
    const one = fixture(1);
    const initial = issueFor(one.submission);
    const first = prepareSameIssueReview({
      issue: initial,
      issueNumber: 12,
      submissionBytes: one.source,
      revisionBytes: one.revision
    });
    const withFirst = { ...initial, body: first.body };
    expect(
      prepareSameIssueReview({
        issue: withFirst,
        issueNumber: 12,
        submissionBytes: one.source,
        revisionBytes: one.revision
      })
    ).toEqual({ body: first.body, draftNumber: 1, unchanged: true });
    const two = fixture(2);
    const nextSubmission = buildReviewIssueBody(withFirst.body, two.submission, token);
    const next = prepareSameIssueReview({
      issue: { ...withFirst, body: nextSubmission },
      issueNumber: 12,
      submissionBytes: two.source,
      revisionBytes: two.revision
    });
    expect(next.draftNumber).toBe(2);
    expect(next.body).toContain("## AI review — draft 2");
    expect(next.body.match(/<!-- georef-ai-revision-bundle:start -->/g)).toHaveLength(1);
    const archive =
      /<!-- georef-ai-draft-archive:start -->\n([^\n]+)\n<!-- georef-ai-draft-archive:end -->/.exec(
        next.body
      );
    expect(archive).not.toBeNull();
    const records = JSON.parse(Buffer.from(archive[1], "base64").toString("utf8"));
    expect(records).toEqual([
      {
        number: 1,
        source: one.source.toString("base64"),
        revision: one.revision.toString("base64")
      }
    ]);
  });

  it("rejects stale submissions, malformed sections and edits to machine-owned draft text", () => {
    const one = fixture(1);
    const issue = issueFor(one.submission);
    const two = fixture(2);
    expect(() =>
      prepareSameIssueReview({
        issue,
        issueNumber: 12,
        submissionBytes: two.source,
        revisionBytes: two.revision
      })
    ).toThrow(/does not match/);
    const first = prepareSameIssueReview({
      issue,
      issueNumber: 12,
      submissionBytes: one.source,
      revisionBytes: one.revision
    });
    const altered = {
      ...issue,
      body: first.body.replace("Unapproved AI-assisted draft", "User changed this draft")
    };
    expect(() =>
      prepareSameIssueReview({
        issue: altered,
        issueNumber: 12,
        submissionBytes: one.source,
        revisionBytes: one.revision
      })
    ).toThrow(/modified/);
    const broken = { ...issue, body: first.body + "\n<!-- georef-ai-revision-bundle:start -->" };
    expect(() =>
      prepareSameIssueReview({
        issue: broken,
        issueNumber: 12,
        submissionBytes: one.source,
        revisionBytes: one.revision
      })
    ).toThrow(/ambiguous/);
    const legacy = { ...issue, body: issue.body + "\n<!-- georef-ai-revision-bundle:start -->" };
    expect(() =>
      prepareSameIssueReview({
        issue: legacy,
        issueNumber: 12,
        submissionBytes: one.source,
        revisionBytes: one.revision
      })
    ).toThrow(/legacy/);
  });

  it("fails before writing when the Issue changes and makes confirmed retries idempotent", () => {
    const { submission, source, revision } = fixture();
    const issue = issueFor(submission);
    const read = vi
      .fn()
      .mockReturnValueOnce(issue)
      .mockReturnValueOnce({ ...issue, body: issue.body + " changed" });
    const write = vi.fn();
    expect(() =>
      publishSameIssueReview({
        issueNumber: 12,
        submissionBytes: source,
        revisionBytes: revision,
        read,
        write
      })
    ).toThrow(/changed during preparation/);
    expect(write).not.toHaveBeenCalled();
    let current = issue;
    const result = publishSameIssueReview({
      issueNumber: 12,
      submissionBytes: source,
      revisionBytes: revision,
      read: () => current,
      write: (body) => (current = { ...current, body })
    });
    expect(result.draftNumber).toBe(1);
    const retryWrite = vi.fn();
    const retry = publishSameIssueReview({
      issueNumber: 12,
      submissionBytes: source,
      revisionBytes: revision,
      read: () => current,
      write: retryWrite
    });
    expect(retry.unchanged).toBe(true);
    expect(retryWrite).not.toHaveBeenCalled();
  });

  it("rejects an oversized Issue without changing it", () => {
    const { submission, source, revision } = fixture();
    const issue = issueFor(submission);
    issue.body += "x".repeat(60000);
    expect(() =>
      prepareSameIssueReview({
        issue,
        issueNumber: 12,
        submissionBytes: source,
        revisionBytes: revision
      })
    ).toThrow(/60 KB/);
  });
});
