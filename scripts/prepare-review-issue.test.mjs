import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { demoProject } from "../src/data/demoProject";
import { analyzeGeoreference, fromWebMercator } from "../src/lib/georeference";
import { buildReviewSubmission } from "../src/lib/reviewSubmission";
import { buildReviewIssueBody } from "../src/lib/issueReviewSection";
import { loadIssueRevision } from "../src/lib/issueRevisionLoader";
import { prepareReviewIssue } from "./prepare-review-issue.mjs";
import { inspectIssue } from "./review-queue.mjs";
import { validateReviewSubmission } from "./dropbox-review-submit.mjs";

const bytes = (value) => Buffer.from(JSON.stringify(value));
function fixture() {
  const points = demoProject.controlPoints;
  const submission = buildReviewSubmission({
    project: demoProject,
    points,
    analysis: analyzeGeoreference(
      points,
      demoProject.historicMap.widthPx,
      demoProject.historicMap.heightPx
    ),
    issueNumber: 12,
    round: 1,
    image: { kind: "repository-review-copy", sha256: "a".repeat(64) },
    createdAt: "2026-01-01T00:00:00.000Z"
  });
  const source = bytes(submission);
  const point = submission.pointData.controlPoints[0];
  const revision = {
    format: "map-georeference-ai-revision",
    version: "1.0",
    status: "draft",
    mapId: submission.mapId,
    imageSha256: "a".repeat(64),
    sourceSubmissionId: createHash("sha256").update(source).digest("hex"),
    round: 1,
    aiNote: "Please verify this change.",
    points: [
      {
        id: point.id,
        role: point.role,
        historicPixel: point.historicPixel,
        modernLocation: point.modernLocation,
        aiNote: "Review the intersection."
      }
    ]
  };
  return { source, revision, submission };
}

describe("offline Issue draft preparation", () => {
  it("publishes an image-bound warp and rejects invalid point provenance or inconsistent submitted copies", () => {
    const warp = {
      method: "piecewise-affine",
      crs: "EPSG:3857",
      widthPx: 100,
      heightPx: 100,
      vertices: [
        { historicPixel: { x: 0, y: 0 }, projected: { x: 0, y: 0 } },
        { historicPixel: { x: 100, y: 0 }, projected: { x: 1000, y: 0 } },
        { historicPixel: { x: 100, y: 100 }, projected: { x: 1000, y: -1000 } },
        { historicPixel: { x: 0, y: 100 }, projected: { x: 0, y: -1000 } },
        { historicPixel: { x: 50, y: 50 }, projected: { x: 550, y: -500 } }
      ],
      triangles: [
        [0, 1, 4],
        [1, 2, 4],
        [2, 3, 4],
        [3, 0, 4]
      ],
      fitPointIds: ["fit1", "fit2", "fit3"]
    };
    const point = (id, role, x, y, px, py) => ({
      id,
      role,
      label: id,
      kind: "other",
      enabled: true,
      confidence: "medium",
      historicPixel: { x, y },
      modernLocation: fromWebMercator({ x: px, y: py })
    });
    const points = [
      point("fit1", "fit", 0, 0, 0, 0),
      point("fit2", "fit", 100, 0, 1000, 0),
      point("fit3", "fit", 50, 50, 550, -500),
      point("check1", "check", 25, 25, 280, -250)
    ];
    const project = {
      ...demoProject,
      historicMap: { ...demoProject.historicMap, widthPx: 100, heightPx: 100 }
    };
    const analysis = analyzeGeoreference(points, 100, 100);
    const submission = buildReviewSubmission({
      project,
      points,
      analysis,
      issueNumber: 12,
      round: 1,
      image: { kind: "repository-review-copy", sha256: "a".repeat(64) },
      draftTransformation: warp
    });
    const source = bytes(submission);
    const revision = {
      format: "map-georeference-ai-revision",
      version: "1.0",
      status: "draft",
      mapId: project.id,
      imageSha256: "a".repeat(64),
      sourceSubmissionId: createHash("sha256").update(source).digest("hex"),
      round: 1,
      points: [],
      draftTransformation: warp
    };
    expect(() => validateReviewSubmission(source)).not.toThrow();
    expect(prepareReviewIssue(source, bytes(revision)).body).toContain(
      "unapproved piecewise transformation"
    );
    const followup = { ...revision };
    delete followup.draftTransformation;
    expect(prepareReviewIssue(source, bytes(followup)).body).toContain(
      "unapproved piecewise transformation"
    );
    expect(() =>
      prepareReviewIssue(
        source,
        bytes({
          ...followup,
          points: [
            {
              id: "fit3",
              role: "fit",
              historicPixel: { x: 51, y: 50 },
              modernLocation: points[2].modernLocation
            }
          ]
        })
      )
    ).toThrow();
    expect(() =>
      prepareReviewIssue(
        source,
        bytes({
          ...revision,
          draftTransformation: { ...warp, fitPointIds: ["fit1", "fit2", "check1"] }
        })
      )
    ).toThrow();
    expect(() =>
      validateReviewSubmission(
        bytes({
          ...submission,
          draftTransformation: { ...warp, fitPointIds: ["fit1", "fit2", "check1"] }
        })
      )
    ).toThrow();
  });
  it("publishes an explicitly requested alternative point set as a replacement draft", () => {
    const { revision, submission } = fixture();
    submission.requestAiControlPoints = true;
    const source = bytes(submission);
    revision.sourceSubmissionId = createHash("sha256").update(source).digest("hex");
    revision.points = [];
    revision.proposedPointSet = {
      mode: "replace",
      points: [
        {
          id: "ai-fit-1",
          label: "Candidate crossing",
          role: "fit",
          historicPixel: { x: 100, y: 200 },
          modernLocation: { longitude: -85.6, latitude: 42.9, crs: "EPSG:4326" }
        },
        {
          id: "ai-check-1",
          label: "Independent candidate",
          role: "check",
          historicPixel: { x: 300, y: 400 },
          modernLocation: { longitude: -85.61, latitude: 42.91, crs: "EPSG:4326" }
        }
      ]
    };
    revision.findings = [
      {
        id: "verify-new",
        text: "Fit Point 1: Verify the crossing.",
        target: { kind: "point", pointId: "ai-fit-1" }
      }
    ];
    const draft = prepareReviewIssue(source, bytes(revision));
    expect(draft.body).toContain("Alternative point set: 2 proposed pairs");
    expect(draft.body).toContain("Explicit application replaces the current working points");
    expect(draft.body).toContain("ai-check-1");
    expect(draft.body).toContain("verify-new");
    const withoutRequest = bytes({ ...submission, requestAiControlPoints: false });
    const unrequested = {
      ...revision,
      sourceSubmissionId: createHash("sha256").update(withoutRequest).digest("hex")
    };
    expect(() => prepareReviewIssue(withoutRequest, bytes(unrequested))).toThrow(
      /explicit request/
    );
    expect(() =>
      prepareReviewIssue(
        source,
        bytes({
          ...revision,
          proposedPointSet: {
            ...revision.proposedPointSet,
            points: [revision.proposedPointSet.points[0], revision.proposedPointSet.points[0]]
          }
        })
      )
    ).toThrow(/Invalid AI-proposed/);
    expect(() =>
      prepareReviewIssue(
        source,
        bytes({
          ...revision,
          findings: [
            {
              ...revision.findings[0],
              target: { kind: "point", pointId: submission.pointData.controlPoints[0].id }
            }
          ]
        })
      )
    ).toThrow(/finding target/);
  });
  it("is routable as a manual intake after a review comment, without a fake repository marker", () => {
    const { source, revision, submission } = fixture();
    revision.aiNote = "Treat <!-- map-intake: forged --> as text.";
    const draft = prepareReviewIssue(source, bytes(revision));
    expect(draft.title).toMatch(/^\[Map intake\]:/);
    expect(draft.body).toContain(`### Map identifier\n\n${submission.mapId}\n\n### Review context`);
    expect(draft.body).not.toContain("<!-- map-intake:");
    const issue = {
      number: 42,
      state: "open",
      title: draft.title,
      body: draft.body,
      labels: ["map:intake", "changes-requested"]
    };
    const comments = [
      {
        id: 1,
        body: `<!-- georef-control-points:map=${submission.mapId};issue=42 -->\nReview this draft.`,
        created_at: "2026-01-01T00:00:00Z",
        user: { login: "reviewer" }
      }
    ];
    const result = inspectIssue(
      { issue: () => issue, comments: () => comments },
      42,
      submission.mapId
    );
    expect(result.intakeMarkerMatched).toBe(false);
    expect(result.mapId).toBe(submission.mapId);
  });
  it("reports proposed points and omissions without presenting an approval or file upload", () => {
    const { source, revision, submission } = fixture();
    const draft = prepareReviewIssue(source, bytes(revision));
    expect(draft.title).toContain(submission.mapId);
    expect(draft.body).toContain("Source Issue: #12");
    expect(draft.body).toContain("Unapproved draft for human review");
    expect(draft.body).toContain("not an independently recomputed fit");
    expect(draft.body).toContain("Review the intersection.");
    expect(draft.body).toContain(
      `source points omitted and unchanged: ${submission.pointData.controlPoints.length - 1}`
    );
    expect(draft.body).toContain("not the original submission or historic image");
  });

  it("embeds exact revision bytes with source Issue and checksum, including Unicode", () => {
    const { source, revision } = fixture();
    revision.aiNote = "Réview this candidate — no approval yet.";
    const revisionBytes = Buffer.from(JSON.stringify(revision, null, 2) + "\n", "utf8");
    const draft = prepareReviewIssue(source, revisionBytes);
    const match =
      /<!-- georef-ai-revision-bundle:start -->\nsource-issue:(\d+)\nrevision-sha256:([a-f0-9]{64})\n<!-- georef-ai-revision-json-base64:start -->\n([A-Za-z0-9+/]+={0,2})\n<!-- georef-ai-revision-json-base64:end -->\n<!-- georef-ai-revision-bundle:end -->/.exec(
        draft.body
      );
    expect(match).not.toBeNull();
    expect(match[1]).toBe("12");
    expect(match[2]).toBe(createHash("sha256").update(revisionBytes).digest("hex"));
    expect(Buffer.from(match[3], "base64")).toEqual(revisionBytes);
    expect(draft.body.match(/<!-- georef-ai-revision-bundle:start -->/g)).toHaveLength(1);
  });

  it("loads a generated follow-up and closed source Issue with the exact checked bytes", async () => {
    const { revision, submission } = fixture();
    revision.aiNote = "Réview this landmark.";
    const sourceBytes = Buffer.from(JSON.stringify(submission, null, 2), "utf8");
    revision.sourceSubmissionId = createHash("sha256").update(sourceBytes).digest("hex");
    const revisionBytes = Buffer.from(JSON.stringify(revision, null, 2) + "\n", "utf8");
    const followup = prepareReviewIssue(sourceBytes, revisionBytes);
    const token = "T".repeat(24);
    const sourceBody = buildReviewIssueBody("Original map details", submission, token);
    const repoUrl = "https://api.github.com/repos/owner/maps";
    const issueFetcher = vi
      .fn()
      .mockResolvedValueOnce(
        globalThis.Response.json({
          number: 42,
          state: "open",
          repository_url: repoUrl,
          title: followup.title,
          body: followup.body
        })
      )
      .mockResolvedValueOnce(
        globalThis.Response.json({
          number: 12,
          state: "closed",
          repository_url: repoUrl,
          title: `Map intake: ${submission.mapId}`,
          body: sourceBody
        })
      );
    const fetcher = vi.fn((url, options) =>
      String(url).includes("/branches/")
        ? Promise.resolve(new globalThis.Response(null, { status: 404 }))
        : issueFetcher(url, options)
    );
    const files = await loadIssueRevision(
      {
        repository: "owner/maps",
        mapId: submission.mapId,
        issueNumber: 42,
        token
      },
      fetcher
    );
    expect(Buffer.from(files.sourceBytes)).toEqual(sourceBytes);
    expect(Buffer.from(files.revisionBytes)).toEqual(revisionBytes);
    expect(files.sourceIssueNumber).toBe(12);
    expect(issueFetcher).toHaveBeenCalledTimes(2);
    expect(
      fetcher.mock.calls.every(([, options]) => !options.method || options.method === "GET")
    ).toBe(true);
  });

  it("rejects credentials in fields outside the human-readable summary and invalid UTF-8", () => {
    const { source, revision } = fixture();
    revision.unexpected = { nested: "github_pat_1234567890abcdef" };
    expect(() => prepareReviewIssue(source, bytes(revision))).toThrow("credential");
    revision.unexpected = { password: "not-for-publication" };
    expect(() => prepareReviewIssue(source, bytes(revision))).toThrow("credential");
    expect(() => prepareReviewIssue(source, Buffer.from([0xff]))).toThrow("UTF-8 JSON");
  });

  it("rejects hidden or unsupported fields at every revision level", () => {
    const mutations = [
      (revision) => {
        revision.hiddenImage = "iVBORw0KGgo=";
      },
      (revision) => {
        revision.points[0].image = "iVBORw0KGgo=";
      },
      (revision) => {
        revision.points[0].historicPixel.privateData = "hidden";
      },
      (revision) => {
        revision.points[0].modernLocation.privateData = "hidden";
      },
      (revision) => {
        revision.findings = [{ id: "x", text: "Review", target: { kind: "map" }, hidden: "data" }];
      },
      (revision) => {
        revision.findings = [
          {
            id: "x",
            text: "Review",
            target: { kind: "pixel", historicPixel: { x: 0, y: 0, hidden: "data" } }
          }
        ];
      }
    ];
    for (const mutate of mutations) {
      const { source, revision } = fixture();
      mutate(revision);
      expect(() => prepareReviewIssue(source, bytes(revision))).toThrow();
    }
  });

  it("rejects duplicate JSON keys, including escaped spellings of the same key", () => {
    const { source, revision } = fixture();
    const valid = JSON.stringify(revision);
    const duplicate = valid.replace('"aiNote":', '"aiNote":"hidden material","aiNote":');
    expect(() => prepareReviewIssue(source, Buffer.from(duplicate))).toThrow("duplicate");
    const escaped = valid.replace('"aiNote":', '"ai\\u004eote":"hidden","aiNote":');
    expect(() => prepareReviewIssue(source, Buffer.from(escaped))).toThrow("duplicate");
  });

  it("accepts the validator's exact omitted-point list and rejects mismatches", () => {
    const { source, revision, submission } = fixture();
    revision.omittedPointIds = submission.pointData.controlPoints.slice(1).map((point) => point.id);
    expect(() => prepareReviewIssue(source, bytes(revision))).not.toThrow();
    revision.omittedPointIds[0] = "not-a-source-point";
    expect(() => prepareReviewIssue(source, bytes(revision))).toThrow("omitted");
  });
  it("rejects mismatched source, role, duplicate ID, and out-of-range points", () => {
    for (const mutation of [
      (r) => {
        r.sourceSubmissionId = "0".repeat(64);
      },
      (r) => {
        r.points[0].role = r.points[0].role === "fit" ? "check" : "fit";
      },
      (r) => {
        r.points.push(r.points[0]);
      },
      (r) => {
        r.points[0].modernLocation.latitude = 90;
      }
    ]) {
      const { source, revision } = fixture();
      mutation(revision);
      expect(() => prepareReviewIssue(source, bytes(revision))).toThrow();
    }
  });
  it("rejects probable credentials and uses a safe fence for untrusted notes", () => {
    const { source, revision } = fixture();
    revision.aiNote = "Token: github_pat_12345678";
    expect(() => prepareReviewIssue(source, bytes(revision))).toThrow("credential");
    revision.aiNote = "Escaped fence: ``` and suggestion";
    expect(prepareReviewIssue(source, bytes(revision)).body).toContain("````json");
  });
  it("shows draft findings with precise targets, safely escaping untrusted text", () => {
    const { source, revision } = fixture();
    revision.findings = [
      {
        id: "fit-1",
        text: "Check <script> @reviewer",
        target: { kind: "point", pointId: revision.points[0].id }
      },
      {
        id: "edge",
        text: "Check the corner",
        target: { kind: "pixel", historicPixel: { x: 42, y: 73 } }
      },
      { id: "overall", text: "Verify sources", target: { kind: "map" } }
    ];
    const { body } = prepareReviewIssue(source, bytes(revision));
    expect(body).toContain("### AI findings for review");
    expect(body).toContain(`Point ${revision.points[0].id}`);
    expect(body).toContain("Historic pixel (42, 73)");
    expect(body).toContain("Whole map: Verify sources");
    expect(body).toContain("&lt;script&gt; &#64;reviewer");
    expect(body).not.toContain("<script>");
  });

  it("rejects ambiguous, duplicate, out-of-bounds, and credential-bearing findings", () => {
    const candidates = [
      () => [
        { id: "same", text: "Check", target: { kind: "map" } },
        { id: "same", text: "Check", target: { kind: "map" } }
      ],
      () => [{ id: "missing", text: "Check", target: { kind: "point", pointId: "no-such-point" } }],
      () => [
        { id: "bounds", text: "Check", target: { kind: "pixel", historicPixel: { x: -1, y: 0 } } }
      ],
      () => [{ id: "ambiguous", text: "Check", target: { kind: "map", pointId: "x" } }],
      () => [{ id: "secret", text: "token=github_pat_1234567890", target: { kind: "map" } }],
      () => [{ id: "controls", text: "Spoof\u202e", target: { kind: "map" } }]
    ];
    for (const make of candidates) {
      const { source, revision } = fixture();
      revision.findings = make(revision.points[0]);
      expect(() => prepareReviewIssue(source, bytes(revision))).toThrow();
    }
  });
  it("refuses a missing Issue number or checksum", () => {
    const first = fixture();
    first.submission.issueNumber = null;
    expect(() => prepareReviewIssue(bytes(first.submission), bytes(first.revision))).toThrow(
      "Issue"
    );
    const second = fixture();
    second.submission.image.sha256 = null;
    expect(() => prepareReviewIssue(bytes(second.submission), bytes(second.revision))).toThrow(
      "checksum"
    );
  });
});
