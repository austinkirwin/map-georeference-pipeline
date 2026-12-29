import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AiReviewFindings } from "../src/components/AiReviewFindings";
import { demoProject } from "../src/data/demoProject";
import { analyzeGeoreference } from "../src/lib/georeference";
import { buildReviewIssueBody } from "../src/lib/issueReviewSection";
import { loadIssueRevision } from "../src/lib/issueRevisionLoader";
import { previewManualRevision } from "../src/lib/manualRevisionImport";
import { buildReviewSubmission } from "../src/lib/reviewSubmission";
import { prepareSameIssueReview } from "./update-review-issue.mjs";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const imageHash = "a".repeat(64);

function review(round, finding) {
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
    image: { kind: "repository-review-copy", sha256: imageHash },
    createdAt: `2026-01-0${round}T00:00:00.000Z`
  });
  const source = Buffer.from(JSON.stringify(submission, null, 2));
  const revision = Buffer.from(
    JSON.stringify({
      format: "map-georeference-ai-revision",
      version: "1.0",
      status: "draft",
      mapId: submission.mapId,
      imageSha256: imageHash,
      sourceSubmissionId: sha(source),
      round,
      points: [],
      findings: [{ id: `finding-${round}`, text: finding, target: { kind: "map" } }]
    })
  );
  return { submission, source, revision };
}

describe("latest AI finding handoff", () => {
  it("shows the latest published finding in the Page rather than the prior finding", async () => {
    const first = review(1, "Prior finding about the bridge");
    const latest = review(2, "New finding about the crossing");
    const issue = {
      number: 12,
      state: "open",
      updated_at: "2026-01-01T00:00:00Z",
      repository_url: "https://api.github.com/repos/owner/maps",
      title: `Map intake: ${first.submission.mapId}`,
      body: buildReviewIssueBody("A user's original details.", first.submission, "t".repeat(24)),
      labels: [{ name: "changes-requested" }]
    };
    const publishedFirst = prepareSameIssueReview({
      issue,
      issueNumber: 12,
      submissionBytes: first.source,
      revisionBytes: first.revision
    });
    const resubmitted = buildReviewIssueBody(
      publishedFirst.body,
      latest.submission,
      "t".repeat(24)
    );
    const publishedLatest = prepareSameIssueReview({
      issue: { ...issue, body: resubmitted },
      issueNumber: 12,
      submissionBytes: latest.source,
      revisionBytes: latest.revision
    });
    const load = vi.fn(async (url) =>
      String(url).includes("/branches/")
        ? new globalThis.Response(null, { status: 404 })
        : globalThis.Response.json({ ...issue, body: publishedLatest.body })
    );
    const files = await loadIssueRevision(
      { repository: "owner/maps", mapId: demoProject.id, issueNumber: 12 },
      load
    );
    const preview = previewManualRevision({
      source: JSON.parse(Buffer.from(files.sourceBytes).toString("utf8")),
      sourceFileSha256: sha(files.sourceBytes),
      imageSha256: imageHash,
      revision: JSON.parse(Buffer.from(files.revisionBytes).toString("utf8")),
      project: demoProject,
      issueNumber: 12,
      currentPoints: demoProject.controlPoints
    });
    const html = renderToStaticMarkup(
      createElement(AiReviewFindings, {
        findings: preview.findings,
        controlPoints: demoProject.controlPoints,
        transformAvailable: true,
        onSelect: () => {}
      })
    );
    expect(files.draftNumber).toBe(2);
    expect(files.currentSubmissionMatches).toBe(false);
    expect(html).toContain("New finding about the crossing");
    expect(html).not.toContain("Prior finding about the bridge");
    expect(publishedLatest.body).not.toContain("Prior finding about the bridge");
  });
});
