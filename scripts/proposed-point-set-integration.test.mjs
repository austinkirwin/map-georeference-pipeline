import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { demoProject } from "../src/data/demoProject";
import { analyzeGeoreference } from "../src/lib/georeference";
import { buildReviewIssueBody } from "../src/lib/issueReviewSection";
import { loadIssueRevision } from "../src/lib/issueRevisionLoader";
import { previewManualRevision } from "../src/lib/manualRevisionImport";
import { buildReviewSubmission } from "../src/lib/reviewSubmission";
import { prepareSameIssueReview } from "./update-review-issue.mjs";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

describe("AI-proposed landmark handoff", () => {
  it("preserves the submitted points and delivers a replacement proposal for explicit preview", async () => {
    const imageHash = "a".repeat(64);
    const original = demoProject.controlPoints;
    const submission = {
      ...buildReviewSubmission({
        project: demoProject,
        points: original,
        analysis: analyzeGeoreference(
          original,
          demoProject.historicMap.widthPx,
          demoProject.historicMap.heightPx
        ),
        issueNumber: 12,
        round: 1,
        image: { kind: "repository-review-copy", sha256: imageHash },
        createdAt: "2026-01-01T00:00:00.000Z"
      }),
      requestAiControlPoints: true
    };
    const source = Buffer.from(JSON.stringify(submission, null, 2));
    const points = [
      {
        id: "ai-fit",
        label: "Proposed crossing",
        role: "fit",
        historicPixel: { x: 20, y: 30 },
        modernLocation: { longitude: -85.6, latitude: 42.9, crs: "EPSG:4326" }
      },
      {
        id: "ai-fit-2",
        label: "Proposed second crossing",
        role: "fit",
        historicPixel: { x: 120, y: 30 },
        modernLocation: { longitude: -85.59, latitude: 42.9, crs: "EPSG:4326" }
      },
      {
        id: "ai-fit-3",
        label: "Proposed third crossing",
        role: "fit",
        historicPixel: { x: 20, y: 130 },
        modernLocation: { longitude: -85.6, latitude: 42.91, crs: "EPSG:4326" }
      },
      {
        id: "ai-check",
        label: "Proposed bridge",
        role: "check",
        historicPixel: { x: 100, y: 110 },
        modernLocation: { longitude: -85.592, latitude: 42.908, crs: "EPSG:4326" }
      }
    ];
    const revision = Buffer.from(
      JSON.stringify({
        format: "map-georeference-ai-revision",
        version: "1.0",
        status: "draft",
        mapId: submission.mapId,
        imageSha256: imageHash,
        sourceSubmissionId: sha(source),
        round: 1,
        points: [],
        proposedPointSet: { mode: "replace", points },
        findings: [
          {
            id: "finding",
            text: "Confirm this crossing",
            target: { kind: "point", pointId: "ai-fit" }
          }
        ]
      })
    );
    const issue = {
      number: 12,
      state: "open",
      updated_at: "2026-01-01T00:00:00Z",
      repository_url: "https://api.github.com/repos/owner/maps",
      title: `Map intake: ${submission.mapId}`,
      body: buildReviewIssueBody("A user's original details.", submission, "t".repeat(24)),
      labels: [{ name: "changes-requested" }]
    };
    const result = prepareSameIssueReview({
      issue,
      issueNumber: 12,
      submissionBytes: source,
      revisionBytes: revision
    });
    const load = vi.fn(async (url) =>
      String(url).includes("/branches/")
        ? new globalThis.Response(null, { status: 404 })
        : globalThis.Response.json({ ...issue, body: result.body })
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
      currentPoints: original
    });
    expect(preview.pointSetReplacesSource).toBe(true);
    expect(preview.baselinePoints).toEqual(original);
    expect(preview.candidatePoints.map(({ id, role }) => ({ id, role }))).toEqual([
      { id: "ai-fit", role: "fit" },
      { id: "ai-fit-2", role: "fit" },
      { id: "ai-fit-3", role: "fit" },
      { id: "ai-check", role: "check" }
    ]);
    expect(preview.findings[0].target).toEqual({ kind: "point", pointId: "ai-fit" });
    expect(preview.analysis.transform).toBeDefined();
    expect(preview.analysis.checkRmseMeters).toBeGreaterThanOrEqual(0);
    const movedCheck = preview.candidatePoints.map((point) =>
      point.role === "check"
        ? { ...point, modernLocation: { ...point.modernLocation, latitude: 42.92 } }
        : point
    );
    const independentlyChecked = analyzeGeoreference(
      movedCheck,
      demoProject.historicMap.widthPx,
      demoProject.historicMap.heightPx
    );
    expect(independentlyChecked.transform).toEqual(preview.analysis.transform);
    expect(independentlyChecked.checkRmseMeters).not.toBeCloseTo(preview.analysis.checkRmseMeters);
  });
});
