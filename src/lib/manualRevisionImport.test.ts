import { describe, expect, it } from "vitest";
import { demoProject } from "../data/demoProject";
import { analyzeGeoreference } from "./georeference";
import { buildReviewSubmission } from "./reviewSubmission";
import {
  previewManualRevision,
  revisionContextMatches,
  type ManualRevisionInput
} from "./manualRevisionImport";

const fileHash = "a".repeat(64);
const imageHash = "b".repeat(64);

function fixture() {
  const points = demoProject.controlPoints.map((point) => ({
    ...point,
    historicPixel: { ...point.historicPixel },
    modernLocation: { ...point.modernLocation }
  }));
  const source = buildReviewSubmission({
    project: demoProject,
    points,
    analysis: analyzeGeoreference(
      points,
      demoProject.historicMap.widthPx,
      demoProject.historicMap.heightPx
    ),
    issueNumber: 42,
    round: 1,
    image: { kind: "repository-review-copy", sha256: imageHash },
    createdAt: "2026-01-01T00:00:00.000Z"
  });
  const revision = {
    format: "map-georeference-ai-revision",
    version: "1.0",
    status: "draft",
    mapId: demoProject.id,
    imageSha256: imageHash,
    sourceSubmissionId: fileHash,
    round: 1,
    points: [
      {
        id: points[0].id,
        role: points[0].role,
        historicPixel: { ...points[0].historicPixel, x: points[0].historicPixel.x + 1 },
        modernLocation: { ...points[0].modernLocation },
        aiNote: "Review this crossing."
      }
    ]
  };
  const input: ManualRevisionInput = {
    source,
    sourceFileSha256: fileHash,
    imageSha256: imageHash,
    revision,
    project: demoProject,
    issueNumber: 42,
    currentPoints: points
  };
  return { points, source, revision, input };
}

describe("manual revision preview", () => {
  it("previews an opted-in AI point set as a separate unapproved replacement", () => {
    const { input, points, source, revision } = fixture();
    const proposed = [
      {
        id: "ai-fit",
        label: "Street crossing",
        role: "fit",
        historicPixel: { x: 50, y: 100 },
        modernLocation: { longitude: -85.6, latitude: 42.9, crs: "EPSG:4326" },
        aiNote: "Confirm the roads"
      },
      {
        id: "ai-check",
        label: "Independent bridge",
        role: "check",
        historicPixel: { x: 100, y: 200 },
        modernLocation: { longitude: -85.5, latitude: 42.8, crs: "EPSG:4326" }
      }
    ];
    const proposal = {
      ...revision,
      points: [],
      proposedPointSet: { mode: "replace", points: proposed },
      findings: [{ id: "finding", text: "Confirm", target: { kind: "point", pointId: "ai-fit" } }]
    };
    expect(() => previewManualRevision({ ...input, revision: proposal })).toThrow(/unrequested/);
    const preview = previewManualRevision({
      ...input,
      source: { ...source, requestAiControlPoints: true },
      revision: proposal
    });
    expect(preview.pointSetReplacesSource).toBe(true);
    expect(preview.proposedPointCount).toBe(2);
    expect(preview.baselinePoints).toEqual(points);
    expect(input.currentPoints).toEqual(points);
    expect(
      preview.candidatePoints.map(({ id, role, confidence, kind, enabled }) => ({
        id,
        role,
        confidence,
        kind,
        enabled
      }))
    ).toEqual([
      { id: "ai-fit", role: "fit", confidence: "low", kind: "other", enabled: true },
      { id: "ai-check", role: "check", confidence: "low", kind: "other", enabled: true }
    ]);
    expect(preview.candidatePoints[0]).not.toHaveProperty("reviewerNote");
    expect(preview.notes).toEqual([{ id: "ai-fit", text: "Confirm the roads" }]);
    expect(preview.analysis).toEqual(
      analyzeGeoreference(
        preview.candidatePoints,
        demoProject.historicMap.widthPx,
        demoProject.historicMap.heightPx
      )
    );
  });
  it("rejects a preview after its image, dimensions, Issue, or points change", () => {
    const context = {
      projectId: "test-map",
      imageUrl: "/map.png",
      widthPx: 100,
      heightPx: 200,
      issueNumber: 2,
      pointSnapshot: "[]"
    };
    expect(revisionContextMatches(context, { ...context })).toBe(true);
    for (const change of [
      { widthPx: 101 },
      { heightPx: 201 },
      { imageUrl: "/other.png" },
      { issueNumber: 3 },
      { pointSnapshot: "changed" }
    ]) {
      expect(revisionContextMatches(context, { ...context, ...change })).toBe(false);
    }
  });

  it("previews without modifying current points, keeps roles and omitted points, and recalculates QA", () => {
    const { input, points } = fixture();
    const originalX = points[0].historicPixel.x;
    const preview = previewManualRevision(input);
    expect(points[0].historicPixel.x).toBe(originalX);
    expect(preview.candidatePoints[0].historicPixel.x).toBe(originalX + 1);
    expect(preview.candidatePoints.map((point) => point.role)).toEqual(
      points.map((point) => point.role)
    );
    expect(preview.candidatePoints.map((point) => point.enabled)).toEqual(
      points.map((point) => point.enabled)
    );
    expect(preview.omittedPointIds).toEqual(points.slice(1).map((point) => point.id));
    expect(preview.changedCount).toBe(1);
    expect(preview.notes[0].text).toBe("Review this crossing.");
    expect(preview.analysis).toEqual(
      analyzeGeoreference(
        preview.candidatePoints,
        demoProject.historicMap.widthPx,
        demoProject.historicMap.heightPx
      )
    );
  });

  it("exposes verified-shape findings on the preview without changing source points", () => {
    const { input, revision, points } = fixture();
    const findings = [
      {
        id: "note-1",
        text: "Check this location",
        target: { kind: "point", pointId: points[0].id }
      },
      {
        id: "note-2",
        text: "Check this region",
        target: { kind: "pixel", historicPixel: { x: 20, y: 30 } }
      }
    ];
    expect(
      previewManualRevision({ ...input, revision: { ...revision, findings } }).findings
    ).toEqual(findings);
    expect(previewManualRevision(input).findings).toEqual([]);
  });

  it("separates submitted reviewer pins from exact copies in the AI review", () => {
    const { input, source, revision } = fixture();
    const pin = { id: "pin-1", historicPixel: { x: 20, y: 30 }, comment: "Check alignment" };
    const finding = {
      id: "reviewer-pin-1",
      text: "Reviewer pin 1: Check alignment",
      target: { kind: "pixel", historicPixel: pin.historicPixel }
    };
    const preview = previewManualRevision({
      ...input,
      source: {
        ...source,
        suggestionPins: [pin],
        pointData: { ...source.pointData, suggestionPins: [pin] }
      },
      revision: { ...revision, findings: [finding] }
    });
    expect(preview.findings).toEqual([]);
    expect(preview.reviewerFindings).toMatchObject([
      {
        reviewerPinNumber: 1,
        text: "Check alignment",
        target: { kind: "pixel", historicPixel: { x: 20, y: 30 } }
      }
    ]);
  });

  it("rejects mismatched files, image, Issue and stale current point coordinates", () => {
    const { input, points, source } = fixture();
    expect(() => previewManualRevision({ ...input, imageSha256: "c".repeat(64) })).toThrow();
    expect(() => previewManualRevision({ ...input, sourceFileSha256: "c".repeat(64) })).toThrow();
    expect(() => previewManualRevision({ ...input, issueNumber: 43 })).toThrow();
    expect(() =>
      previewManualRevision({
        ...input,
        source: { ...source, pointData: { ...source.pointData, version: "2.0" } }
      })
    ).toThrow();
    expect(() =>
      previewManualRevision({
        ...input,
        currentPoints: points.map((point, index) =>
          index === 0 ? { ...point, enabled: !point.enabled } : point
        )
      })
    ).toThrow();
    expect(() =>
      previewManualRevision({
        ...input,
        currentPoints: points.map((point, index) =>
          index === 0
            ? { ...point, historicPixel: { ...point.historicPixel, x: point.historicPixel.x + 1 } }
            : point
        )
      })
    ).toThrow();
  });

  it("rejects proposed role changes, unknown points and out-of-range pixels", () => {
    const { input, revision } = fixture();
    const candidate = revision.points[0];
    expect(() =>
      previewManualRevision({
        ...input,
        revision: {
          ...revision,
          points: [{ ...candidate, role: candidate.role === "fit" ? "check" : "fit" }]
        }
      })
    ).toThrow();
    expect(() =>
      previewManualRevision({
        ...input,
        revision: { ...revision, points: [{ ...candidate, id: "unrelated" }] }
      })
    ).toThrow();
    expect(() =>
      previewManualRevision({
        ...input,
        revision: { ...revision, points: [{ ...candidate, historicPixel: { x: -1, y: 0 } }] }
      })
    ).toThrow();
  });

  it("allows an explicitly chosen empty fresh session to preview a different Issue's draft", () => {
    const { input, points } = fixture();
    const preview = previewManualRevision({
      ...input,
      issueNumber: 43,
      currentPoints: [],
      freshSession: true
    });
    expect(preview.sourceIssueNumber).toBe(42);
    expect(preview.baselinePoints).toEqual(points);
    expect(preview.candidatePoints[0].historicPixel.x).toBe(points[0].historicPixel.x + 1);
    expect(preview.candidatePoints.map((point) => [point.id, point.role, point.enabled])).toEqual(
      points.map((point) => [point.id, point.role, point.enabled])
    );
    expect(() => previewManualRevision({ ...input, issueNumber: 43, currentPoints: [] })).toThrow();
    expect(() =>
      previewManualRevision({ ...input, issueNumber: 43, freshSession: true })
    ).toThrow();
  });

  it("rejects untrusted malformed source points in a fresh session", () => {
    const { input, source } = fixture();
    const original = source.pointData.controlPoints;
    for (const changed of [
      { ...original[0], role: "unknown" },
      { ...original[0], enabled: "true" },
      { ...original[0], historicPixel: { x: -1, y: 0 } },
      { ...original[0], modernLocation: { longitude: 0, latitude: 90, crs: "EPSG:4326" } },
      { ...original[0], kind: "invalid" },
      { ...original[0], source: { id: "s", title: "t", accessedAt: 3 } }
    ]) {
      expect(() =>
        previewManualRevision({
          ...input,
          issueNumber: 43,
          currentPoints: [],
          freshSession: true,
          source: {
            ...source,
            pointData: { ...source.pointData, controlPoints: [changed, ...original.slice(1)] }
          }
        })
      ).toThrow();
    }
    expect(() =>
      previewManualRevision({
        ...input,
        issueNumber: 43,
        currentPoints: [],
        freshSession: true,
        source: {
          ...source,
          pointData: { ...source.pointData, controlPoints: [original[0], original[0]] }
        }
      })
    ).toThrow();
    expect(() =>
      previewManualRevision({
        ...input,
        issueNumber: 43,
        currentPoints: [],
        freshSession: true,
        imageSha256: "c".repeat(64)
      })
    ).toThrow();
    expect(() =>
      previewManualRevision({
        ...input,
        issueNumber: 43,
        currentPoints: [],
        freshSession: true,
        sourceFileSha256: "c".repeat(64)
      })
    ).toThrow();
  });
});
