import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { demoProject } from "../src/data/demoProject";
import { analyzeGeoreference } from "../src/lib/georeference";
import { buildReviewSubmission } from "../src/lib/reviewSubmission";
import { buildReviewIssueBody } from "../src/lib/issueReviewSection";
import { loadIssueRevision } from "../src/lib/issueRevisionLoader";
import { prepareSameIssueReview, publishSameIssueReview } from "./update-review-issue.mjs";
import { prepareReviewIssue } from "./prepare-review-issue.mjs";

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
    expect(result.body).toContain(issue.body);
    expect(
      result.body.startsWith(
        `## [Open Review Page](https://owner.github.io/maps/?map=${submission.mapId}&issue=12)\n\n`
      )
    ).toBe(true);
    expect(result.body).toContain("## AI review — draft 1");
    expect(result.body.match(/<!-- georef-ai-revision-bundle:start -->/g)).toHaveLength(1);
    const fetcher = vi.fn(async (url) =>
      String(url).includes("/branches/")
        ? new globalThis.Response(null, { status: 404 })
        : globalThis.Response.json({ ...issue, body: result.body })
    );
    const files = await loadIssueRevision(
      { repository: "owner/maps", mapId: submission.mapId, issueNumber: 12 },
      fetcher
    );
    expect(Buffer.from(files.sourceBytes)).toEqual(source);
    expect(Buffer.from(files.revisionBytes)).toEqual(revision);
    expect(files.sourceIssueNumber).toBe(12);
    expect(files.reviewIssueNumber).toBe(12);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("moves a trusted existing link to the top and repairs a missing header on a retry", () => {
    const { submission, source, revision } = fixture();
    const issue = issueFor(submission);
    const link = `## [Open Review Page](https://owner.github.io/maps/?map=${submission.mapId}&issue=12)`;
    issue.body += `\n\n${link}\n`;
    const first = prepareSameIssueReview({
      issue,
      issueNumber: 12,
      submissionBytes: source,
      revisionBytes: revision
    });
    expect(first.body.startsWith(`${link}\n\n`)).toBe(true);
    expect(first.body.match(/## \[Open Review Page\]/g)).toHaveLength(1);
    const missing = { ...issue, body: first.body.replace(`${link}\n\n`, "") };
    const repaired = prepareSameIssueReview({
      issue: missing,
      issueNumber: 12,
      submissionBytes: source,
      revisionBytes: revision
    });
    expect(repaired.body.startsWith(`${link}\n\n`)).toBe(true);
    expect(repaired.draftNumber).toBe(1);
    expect(repaired.unchanged).toBe(false);
    expect(
      prepareSameIssueReview({
        issue: { ...issue, body: repaired.body },
        issueNumber: 12,
        submissionBytes: source,
        revisionBytes: revision
      }).unchanged
    ).toBe(true);
  });

  it("uses an explicitly trusted custom picker and refuses arbitrary or mismatched Issue links", () => {
    const { submission, source, revision } = fixture();
    const issue = issueFor(submission);
    const custom = "https://review.example/picker/";
    const link = `## [Open Review Page](${custom}?issue=12&map=${submission.mapId})`;
    issue.body = `${issue.body}\n\n${link}\n`;
    const customResult = prepareSameIssueReview({
      issue,
      issueNumber: 12,
      submissionBytes: source,
      revisionBytes: revision,
      pickerUrl: custom
    });
    expect(
      customResult.body.startsWith(
        `## [Open Review Page](${custom}?map=${submission.mapId}&issue=12)\n\n`
      )
    ).toBe(true);
    expect(() =>
      prepareSameIssueReview({
        issue,
        issueNumber: 12,
        submissionBytes: source,
        revisionBytes: revision
      })
    ).toThrow(/trusted picker/);
    expect(() =>
      prepareSameIssueReview({
        issue,
        issueNumber: 12,
        submissionBytes: source,
        revisionBytes: revision,
        pickerUrl: "http://review.example/"
      })
    ).toThrow(/valid HTTPS/);
    const wrong = { ...issue, body: issue.body.replace("issue=12", "issue=99") };
    expect(() =>
      prepareSameIssueReview({
        issue: wrong,
        issueNumber: 12,
        submissionBytes: source,
        revisionBytes: revision,
        pickerUrl: custom
      })
    ).toThrow(/trusted picker/);
  });

  it("does not move or interpret review text inside the saved submission section as the header", () => {
    const { submission, source, revision } = fixture();
    const issue = issueFor(submission);
    const untrustedText = "## [Open Review Page](https://unexpected.example/?map=other&issue=99)";
    issue.body = issue.body.replace(
      "<!-- georef-review-submission:end -->",
      `${untrustedText}\n<!-- georef-review-submission:end -->`
    );
    const result = prepareSameIssueReview({
      issue,
      issueNumber: 12,
      submissionBytes: source,
      revisionBytes: revision
    });
    expect(
      result.body.startsWith(
        `## [Open Review Page](https://owner.github.io/maps/?map=${submission.mapId}&issue=12)\n\n`
      )
    ).toBe(true);
    expect(result.body).toContain(`${untrustedText}\n<!-- georef-review-submission:end -->`);
  });

  it("refuses picker URLs containing credential-like parameters or values", () => {
    const { submission, source, revision } = fixture();
    const issue = issueFor(submission);
    for (const pickerUrl of [
      "https://review.example/?token=example",
      "https://review.example/?api_key=example",
      "https://review.example/?client_secret=example",
      "https://review.example/?return=ghp_abcdefghijklmnop"
    ]) {
      expect(() =>
        prepareSameIssueReview({
          issue,
          issueNumber: 12,
          submissionBytes: source,
          revisionBytes: revision,
          pickerUrl
        })
      ).toThrow(/must not contain credentials/);
    }
  });

  it("does not increment the count on retries and replaces previous content on a new draft", () => {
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
    expect(next.body).not.toContain("georef-ai-draft-archive");
    expect(next.body).not.toContain(one.source.toString("base64"));
    expect(next.body).not.toContain(one.revision.toString("base64"));
    expect(next.body).not.toContain("Draft 1 needs human review.");
    expect(next.body).toContain("Draft 2 needs human review.");
  });

  it("removes a previous archive during an identical retry without incrementing the draft", () => {
    const one = fixture(1);
    const first = prepareSameIssueReview({
      issue: issueFor(one.submission),
      issueNumber: 12,
      submissionBytes: one.source,
      revisionBytes: one.revision
    });
    const two = fixture(2);
    const secondSubmission = buildReviewIssueBody(first.body, two.submission, token);
    const second = prepareSameIssueReview({
      issue: { ...issueFor(two.submission), body: secondSubmission },
      issueNumber: 12,
      submissionBytes: two.source,
      revisionBytes: two.revision
    });
    const archive = Buffer.from(
      JSON.stringify([
        {
          number: 1,
          source: one.source.toString("base64"),
          revision: one.revision.toString("base64")
        }
      ])
    ).toString("base64");
    const withArchive = second.body.replace(
      "<!-- georef-ai-drafts:end -->",
      `<details><summary>Earlier AI drafts (machine-readable)</summary>\n\n<!-- georef-ai-draft-archive:start -->\n${archive}\n<!-- georef-ai-draft-archive:end -->\n\n</details>\n\n<!-- georef-ai-drafts:end -->`
    );
    const cleaned = prepareSameIssueReview({
      issue: { ...issueFor(two.submission), body: withArchive },
      issueNumber: 12,
      submissionBytes: two.source,
      revisionBytes: two.revision
    });
    expect(cleaned.draftNumber).toBe(2);
    expect(cleaned.unchanged).toBe(false);
    expect(cleaned.body).not.toContain("georef-ai-draft-archive");
    expect(cleaned.body).not.toContain(one.revision.toString("base64"));
    expect(cleaned.body).toEqual(second.body);
  });

  it("migrates a canonical legacy review from a different source Issue when exact prior submission is supplied", () => {
    const old = fixture(1);
    old.submission.issueNumber = 11;
    old.source = Buffer.from(JSON.stringify(old.submission, null, 2));
    const oldRevision = JSON.parse(old.revision.toString("utf8"));
    oldRevision.sourceSubmissionId = sha(old.source);
    old.revision = Buffer.from(JSON.stringify(oldRevision));
    const latest = fixture(2);
    const issue = issueFor(latest.submission);
    const legacy = prepareReviewIssue(old.source, old.revision).body;
    issue.body += `\n\n${legacy}\n\nReviewer note: leave this text.`;
    expect(() =>
      prepareSameIssueReview({
        issue,
        issueNumber: 12,
        submissionBytes: latest.source,
        revisionBytes: latest.revision
      })
    ).toThrow(/--legacy-submission/);
    const updated = prepareSameIssueReview({
      issue,
      issueNumber: 12,
      submissionBytes: latest.source,
      revisionBytes: latest.revision,
      legacySubmissionBytes: old.source
    });
    expect(updated.body).toContain("Reviewer note: leave this text.");
    expect(updated.body).not.toContain("Draft 1 needs human review.");
    expect(updated.body).not.toContain(old.revision.toString("base64"));
    expect(updated.body.match(/<!-- georef-ai-revision-bundle:start -->/g)).toHaveLength(1);
    const edited = {
      ...issue,
      body: issue.body.replace(
        "### Review context",
        "### Review context\n\nHuman note inside old review."
      )
    };
    expect(() =>
      prepareSameIssueReview({
        issue: edited,
        issueNumber: 12,
        submissionBytes: latest.source,
        revisionBytes: latest.revision,
        legacySubmissionBytes: old.source
      })
    ).toThrow(/differs from its generated text/);
  });

  it("refuses unbounded manual findings instead of erasing or leaving them stale", () => {
    const { submission, source, revision } = fixture();
    const issue = issueFor(submission);
    issue.body += "\n\n## AI findings for review\n\nUnbounded earlier findings.";
    expect(() =>
      prepareSameIssueReview({
        issue,
        issueNumber: 12,
        submissionBytes: source,
        revisionBytes: revision
      })
    ).toThrow(/outside the managed draft/);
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
    ).toThrow(/legacy/i);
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
