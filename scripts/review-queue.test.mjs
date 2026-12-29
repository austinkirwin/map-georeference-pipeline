import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
import { demoProject } from "../src/data/demoProject";
import { analyzeGeoreference } from "../src/lib/georeference";
import { buildReviewSubmission } from "../src/lib/reviewSubmission";
import { buildReviewIssueBody } from "../src/lib/issueReviewSection";
import {
  createGhReader,
  issueBodySubmission,
  repositorySubmission,
  inspectIssue,
  latestReviewRequest,
  listReviewRequests,
  parseReviewQueueArguments
} from "./review-queue.mjs";
import { prepareInitialContext } from "./prepare-initial-context.mjs";
import { reviewQueueState, INTAKE_LABELS, REVIEW_STATE_LABELS } from "./review-queue-labels.mjs";

const marker = (map, issue) => `<!-- georef-control-points:map=${map};issue=${issue} -->\n`;
const intake = (map) => `<!-- map-intake:maps/inbox/${map}/map.json -->`;
const issue = { number: 42, state: "open", body: intake("kentwood-map") };
const comment = (id, body) => ({
  id,
  created_at: `2026-01-01T00:00:${String(id).padStart(2, "0")}Z`,
  body,
  user: { login: "reviewer" }
});

describe("manual read-only review queue", () => {
  it("queues a first Codex draft only after its canonical review image and manifest are ready", () => {
    const queued = { ...issue, labels: [{ name: "queued" }] };
    const reader = {
      issues: () => [queued],
      issue: () => queued,
      comments: () => [],
      canonicalMapReady: () => false
    };
    expect(listReviewRequests(reader, { pendingOnly: true })).toEqual([]);
    expect(listReviewRequests(reader)).toMatchObject([
      { initialDraft: true, canonicalMapReady: false }
    ]);
    expect(() => inspectIssue(reader, 42, "kentwood-map")).toThrow(/not ready/);
    const ready = { ...reader, canonicalMapReady: () => true };
    expect(listReviewRequests(ready, { pendingOnly: true })).toMatchObject([
      { initialDraft: true, canonicalMapReady: true }
    ]);
    expect(inspectIssue(ready, 42, "kentwood-map").initialDraft).toBe(true);
  });

  it("distinguishes queued initial AI contexts from human submissions", () => {
    const image = Buffer.alloc(24);
    Buffer.from("89504e470d0a1a0a", "hex").copy(image);
    image.write("IHDR", 12);
    image.writeUInt32BE(1000, 16);
    image.writeUInt32BE(800, 20);
    const context = prepareInitialContext(
      { id: "kentwood-map", reviewImage: "review-copy.png", widthPx: 1000, heightPx: 800 },
      image,
      "review-copy.png",
      42,
      "2026-01-01T00:00:00.000Z"
    );
    expect(() => repositorySubmission(context, 42, "kentwood-map")).toThrow(
      /AI initial context, not a human submission/
    );
    const queued = { ...issue, labels: [{ name: "queued" }] };
    const reader = {
      issue: () => queued,
      comments: () => [],
      repositorySubmission: () => undefined,
      canonicalMapReady: () => true
    };
    const firstRound = inspectIssue(reader, 42, "kentwood-map");
    expect(firstRound.initialDraft).toBe(true);
    expect(firstRound.submission).toBeUndefined();

    // Legacy initial contexts stored in the Issue retain exact bytes for
    // compatibility, but must never be reported as a human submission.
    const body = `${queued.body}\n<!-- georef-review-submission:start -->\n### Initial AI context\n<!-- georef-review-submission-json-base64:start -->\n${context.toString("base64")}\n<!-- georef-review-submission-json-base64:end -->\n<!-- georef-review-submission:end -->`;
    const legacy = inspectIssue(
      { ...reader, issue: () => ({ ...queued, body }) },
      42,
      "kentwood-map"
    );
    expect(legacy.initialDraft).toBe(true);
    expect(legacy.submission.initialContext).toBe(true);
    expect(legacy.submission.bytes).toEqual(context);
    const queue = { ...reader, issues: () => [{ ...queued, body }] };
    expect(listReviewRequests(queue, { pendingOnly: true })).toMatchObject([
      { issueNumber: 42, initialDraft: true, canonicalMapReady: true }
    ]);
    expect(() =>
      inspectIssue({ ...reader, canonicalMapReady: () => false }, 42, "kentwood-map")
    ).toThrow(/not ready/);
    expect(() =>
      inspectIssue(
        { ...reader, issue: () => ({ ...queued, body }), canonicalMapReady: () => false },
        42,
        "kentwood-map"
      )
    ).toThrow(/not ready/);
  });
  it("extracts exact submitted modern-reference data and rejects mismatched point identifiers", () => {
    const points = demoProject.controlPoints;
    const point = points[0];
    const captured = {
      mapId: demoProject.id,
      pointId: point.id,
      longitude: point.modernLocation.longitude,
      latitude: point.modernLocation.latitude,
      capturedAt: "2026-01-02T03:04:05Z",
      source: "OpenFreeMap / OpenMapTiles / OpenStreetMap contributors",
      coverage: "loaded-viewport-only",
      zoom: 15,
      candidates: {
        roads: [
          {
            name: "Main",
            distanceMeters: 2,
            nearest: {
              longitude: point.modernLocation.longitude,
              latitude: point.modernLocation.latitude
            }
          }
        ],
        intersections: [],
        truncated: false
      }
    };
    const draft = buildReviewSubmission({
      project: demoProject,
      points,
      analysis: analyzeGeoreference(points, 4000, 3000),
      issueNumber: 12,
      round: 1,
      requestAiControlPoints: true,
      image: { kind: "repository-review-copy", sha256: "a".repeat(64) },
      roadCandidateCaptures: [captured],
      createdAt: "2026-01-01T00:00:00Z"
    });
    const body = buildReviewIssueBody("Existing notes", draft, "T".repeat(24));
    const decoded = issueBodySubmission(body, 12, demoProject.id);
    expect(decoded.bytes.toString("utf8")).toBe(JSON.stringify(draft, null, 2));
    expect(decoded.inspection.requestAiControlPoints).toBe(true);
    expect(decoded.inspection.referenceContext).toMatchObject({
      availablePoints: 1,
      unavailablePoints: points.length - 1,
      status: "partial-unverified-loaded-tiles"
    });
    const invalid = {
      ...draft,
      referenceContext: {
        ...draft.referenceContext,
        points: [
          { ...draft.referenceContext.points[0], pointId: "unexpected" },
          ...draft.referenceContext.points.slice(1)
        ]
      }
    };
    expect(() =>
      issueBodySubmission(buildReviewIssueBody("", invalid, "T".repeat(24)), 12, demoProject.id)
    ).toThrow("reference point identifier");
  });
  it("prefers the shared submission and does not mask failures by falling back to old Issue data", () => {
    const shared = {
      bytes: Buffer.from("current"),
      inspection: { round: 2 },
      source: "repository"
    };
    const reader = {
      issue: () => ({ ...issue, labels: [{ name: "changes-requested" }] }),
      comments: () => [],
      repositorySubmission: () => shared
    };
    expect(inspectIssue(reader, 42, "kentwood-map").submission).toBe(shared);
    expect(() =>
      inspectIssue(
        {
          ...reader,
          repositorySubmission: () => {
            throw new Error("cannot read shared data");
          }
        },
        42,
        "kentwood-map"
      )
    ).toThrow("cannot read shared data");
  });
  it("selects the latest matching map and Issue, treating text as untrusted", () => {
    const comments = [
      comment(1, marker("kentwood-map", 42) + "first"),
      comment(2, marker("other-map", 42) + "wrong map"),
      comment(3, marker("kentwood-map", 43) + "wrong Issue"),
      comment(
        4,
        marker("kentwood-map", 42) +
          "newest \u001b[31m token=bad https://x.example/key?q=1 <!-- hidden -->"
      )
    ];
    const selected = latestReviewRequest(comments, 42, "kentwood-map");
    expect(selected.commentId).toBe(4);
    expect(selected.author).toBe("reviewer");
    expect(selected.body).toContain("newest");
    expect(selected.body).toContain("[redacted]");
    expect(selected.body).not.toContain("\u001b");
    expect(selected.body).not.toContain("https://");
    expect(selected.body).not.toContain("hidden");
    const badAuthor = { ...comments[3], user: { login: "reviewer\nforged" } };
    expect(latestReviewRequest([badAuthor], 42, "kentwood-map").author).toBe("unknown");
  });

  it("refuses ambiguous comments and never silently falls back from an oversized newest record", () => {
    const first = comment(1, marker("kentwood-map", 42) + "first");
    const forged = comment(2, marker("kentwood-map", 42) + marker("other-map", 42));
    expect(() => latestReviewRequest([first, forged], 42, "kentwood-map")).toThrow("ambiguous");
    expect(() =>
      latestReviewRequest(
        [first, comment(3, marker("kentwood-map", 42) + "x".repeat(16001))],
        42,
        "kentwood-map"
      )
    ).toThrow("too large");
    expect(() =>
      latestReviewRequest(
        [first, { ...first, id: 2, created_at: "2026-01-01\u001b" }],
        42,
        "kentwood-map"
      )
    ).toThrow("metadata");
  });

  it("requires an exact intake match when available and clearly identifies manually created Issues", () => {
    const comments = [comment(1, marker("kentwood-map", 42) + "request")];
    const reader = { issue: () => issue, comments: () => comments };
    expect(inspectIssue(reader, 42, "kentwood-map").intakeMarkerMatched).toBe(true);
    expect(() =>
      inspectIssue(
        { ...reader, issue: () => ({ ...issue, body: intake("other-map") }) },
        42,
        "kentwood-map"
      )
    ).toThrow("different map");
    expect(() =>
      inspectIssue(
        {
          ...reader,
          issue: () => ({ ...issue, body: intake("other-map") + intake("kentwood-map") })
        },
        42,
        "kentwood-map"
      )
    ).toThrow("ambiguous");
    expect(() =>
      inspectIssue(
        {
          ...reader,
          issue: () => ({ ...issue, body: "<!-- map-intake:maps/inbox/bad_map/map.json -->" })
        },
        42,
        "kentwood-map"
      )
    ).toThrow("ambiguous");
    expect(
      inspectIssue(
        {
          ...reader,
          issue: () => ({
            ...issue,
            title: "[Map intake]: Kentwood",
            body: "### Map identifier\n\nkentwood-map\n\n### Map date\n\n1970"
          })
        },
        42,
        "kentwood-map"
      ).intakeMarkerMatched
    ).toBe(false);
    expect(
      inspectIssue(
        { ...reader, issue: () => ({ ...issue, title: "Map intake: kentwood-map", body: null }) },
        42,
        "kentwood-map"
      ).intakeMarkerMatched
    ).toBe(false);
    expect(() =>
      inspectIssue(
        {
          ...reader,
          issue: () => ({
            ...issue,
            title: "[Map intake]: x",
            body: "### Map identifier\n\nother-map\n"
          })
        },
        42,
        "kentwood-map"
      )
    ).toThrow("different map");
    for (const body of [
      "### Map identifier\n\nkentwood-map\n### Map identifier\n\nkentwood-map",
      "### Map identifier\n\nkentwood-map\nother-map",
      "### Map identifier\n\nNot A Map ID"
    ]) {
      expect(() =>
        inspectIssue(
          { ...reader, issue: () => ({ ...issue, title: "[Map intake]: x", body }) },
          42,
          "kentwood-map"
        )
      ).toThrow();
    }
    expect(() =>
      inspectIssue(
        { ...reader, issue: () => ({ ...issue, title: "Unrelated", body: "Manual intake" }) },
        42,
        "kentwood-map"
      )
    ).toThrow("does not identify");
    expect(() =>
      inspectIssue({ ...reader, issue: () => ({ ...issue, state: "closed" }) }, 42, "kentwood-map")
    ).toThrow("open map Issue");
  });

  it("lists open intake and Issue Form maps with matching records", () => {
    const reader = {
      issues: () => [
        issue,
        { ...issue, number: 43, pull_request: {} },
        {
          ...issue,
          number: 44,
          title: "[Map intake]: local",
          body: "### Map identifier\n\nkentwood-map\n\n### Map date\n\n1970"
        },
        { ...issue, number: 45, body: intake("other-map") }
      ],
      comments: (number) => [comment(1, marker("kentwood-map", number) + "request")]
    };
    expect(listReviewRequests(reader)).toEqual([
      {
        issueNumber: 42,
        mapId: "kentwood-map",
        reviewState: "unknown",
        commentId: 1,
        author: "reviewer",
        createdAt: "2026-01-01T00:00:01Z"
      },
      {
        issueNumber: 44,
        mapId: "kentwood-map",
        reviewState: "unknown",
        commentId: 1,
        author: "reviewer",
        createdAt: "2026-01-01T00:00:01Z"
      }
    ]);
  });

  it("shows one state and excludes conflicting labels from pending work", () => {
    const labels = (names) => names.map((name) => ({ name }));
    expect(reviewQueueState(labels(["map:intake", "changes-requested"]))).toBe("changes-requested");
    expect(reviewQueueState(labels(["Changes-Requested"]))).toBe("changes-requested");
    expect(reviewQueueState(labels(["queued", "changes-requested"]))).toBe("conflicting");
    expect(reviewQueueState(labels(["map:intake"]))).toBe("unlabeled");
    expect(INTAKE_LABELS.map((label) => label.name)).toEqual([
      "map:intake",
      "georeference:needs-landmarks"
    ]);
    expect(REVIEW_STATE_LABELS.map((label) => label.name)).toContain("changes-requested");
    const reader = {
      issues: () => [
        { ...issue, labels: labels(["map:intake", "changes-requested"]) },
        { ...issue, number: 43, labels: labels(["queued", "changes-requested"]) },
        { ...issue, number: 44, labels: labels(["needs-review"]) }
      ],
      comments: (number) => [comment(1, marker("kentwood-map", number) + "request")]
    };
    expect(listReviewRequests(reader).map((record) => record.reviewState)).toEqual([
      "changes-requested",
      "conflicting",
      "needs-review"
    ]);
    expect(
      listReviewRequests(reader, { pendingOnly: true }).map((record) => record.issueNumber)
    ).toEqual([42]);
  });

  it("discovers label-only handoffs on open and closed Issues without fetching comments", () => {
    const labels = [{ name: "map:intake" }, { name: "changes-requested" }];
    const open = { ...issue, labels };
    const closed = { ...open, number: 43, state: "closed" };
    const reader = {
      issues: vi.fn((state) => (state === "closed" ? [closed] : [open])),
      issue: (number) => (number === 43 ? closed : open),
      comments: vi.fn(() => [])
    };
    expect(listReviewRequests(reader, { pendingOnly: true })).toEqual([
      { issueNumber: 42, mapId: "kentwood-map", reviewState: "changes-requested" }
    ]);
    expect(listReviewRequests(reader, { closed: true })).toEqual([
      { issueNumber: 43, mapId: "kentwood-map", reviewState: "changes-requested" }
    ]);
    expect(reader.comments).not.toHaveBeenCalled();
    expect(inspectIssue(reader, 42, "kentwood-map")).toEqual({
      issueNumber: 42,
      mapId: "kentwood-map",
      reviewState: "changes-requested",
      intakeMarkerMatched: true
    });
    expect(inspectIssue(reader, 43, "kentwood-map", { closed: true }).commentId).toBeUndefined();
  });

  it("surfaces conflicting requested labels while excluding them from pending", () => {
    const conflicting = {
      ...issue,
      labels: [{ name: "queued" }, { name: "Changes-Requested" }]
    };
    const reader = {
      issues: () => [conflicting],
      issue: () => conflicting,
      comments: vi.fn(() => [])
    };
    expect(listReviewRequests(reader)).toEqual([
      { issueNumber: 42, mapId: "kentwood-map", reviewState: "conflicting" }
    ]);
    expect(listReviewRequests(reader, { pendingOnly: true })).toEqual([]);
    expect(inspectIssue(reader, 42, "kentwood-map").reviewState).toBe("conflicting");
    expect(() => inspectIssue({ ...reader, issue: () => issue }, 42, "kentwood-map")).toThrow(
      "no changes-requested label"
    );
  });

  it("round-trips exact frontend submission bytes and validates the Issue association", () => {
    const points = demoProject.controlPoints;
    const submitted = buildReviewSubmission({
      project: demoProject,
      points,
      analysis: analyzeGeoreference(
        points,
        demoProject.historicMap.widthPx,
        demoProject.historicMap.heightPx
      ),
      issueNumber: 42,
      round: 2,
      image: { kind: "repository-review-copy", sha256: "a".repeat(64) },
      suggestionPins: [
        { id: "pin1", historicPixel: { x: 10, y: 10 }, comment: "Vérifier l’intersection" }
      ],
      createdAt: "2026-01-01T00:00:00Z"
    });
    const body = buildReviewIssueBody(intake(demoProject.id), submitted, "T".repeat(24));
    const source = Buffer.from(JSON.stringify(submitted, null, 2), "utf8");
    const extracted = issueBodySubmission(body, 42, demoProject.id);
    expect(extracted.bytes.equals(source)).toBe(true);
    expect(extracted.inspection.submissionSha256).toBe(
      createHash("sha256").update(source).digest("hex")
    );
    expect(extracted.inspection.suggestionCount).toBe(1);
    expect(() => issueBodySubmission(body, 43, demoProject.id)).toThrow("different map or Issue");
    expect(() => issueBodySubmission(body + body, 42, demoProject.id)).toThrow("ambiguous");
    expect(() =>
      issueBodySubmission(
        body.replace("<!-- georef-review-submission-json-base64:end -->", ""),
        42,
        demoProject.id
      )
    ).toThrow("incomplete");
    const reader = {
      issue: () => ({ ...issue, body, labels: [{ name: "changes-requested" }] }),
      comments: () => []
    };
    expect(inspectIssue(reader, 42, demoProject.id).submission.bytes.equals(source)).toBe(true);
  });

  it("only accepts --pending as a list filter", () => {
    expect(
      parseReviewQueueArguments(["list", "--pending", "--repo", "owner/repository"]).pendingOnly
    ).toBe(true);
    expect(() =>
      parseReviewQueueArguments([
        "show",
        "--repo",
        "owner/repository",
        "--issue",
        "42",
        "--map",
        "kentwood-map",
        "--pending"
      ])
    ).toThrow();
    expect(() =>
      parseReviewQueueArguments(["list", "--repo", "owner/repository", "--pending", "--pending"])
    ).toThrow();
  });

  it("lists and shows closed review Issues only when explicitly requested", () => {
    const closedIssue = { ...issue, state: "closed" };
    const comments = [comment(1, marker("kentwood-map", 42) + "review feedback")];
    const reader = {
      issues: vi.fn(() => [closedIssue, issue]),
      issue: () => closedIssue,
      comments: () => comments
    };
    expect(listReviewRequests(reader, { closed: true })).toHaveLength(1);
    expect(reader.issues).toHaveBeenCalledWith("closed");
    expect(inspectIssue(reader, 42, "kentwood-map", { closed: true }).body).toBe("review feedback");
    expect(() => inspectIssue(reader, 42, "kentwood-map")).toThrow("open map Issue");
    expect(
      parseReviewQueueArguments(["list", "--repo", "owner/repository", "--closed"]).closed
    ).toBe(true);
    expect(
      parseReviewQueueArguments([
        "show",
        "--repo",
        "owner/repository",
        "--issue",
        "42",
        "--map",
        "kentwood-map",
        "--closed"
      ]).closed
    ).toBe(true);
    expect(() =>
      parseReviewQueueArguments(["list", "--repo", "owner/repository", "--closed", "--closed"])
    ).toThrow();
    const run = vi.fn(() => JSON.stringify([[closedIssue]]));
    createGhReader("owner/repository", run).issues("closed");
    expect(run.mock.calls[0][1]).toContain(
      "/repos/owner/repository/issues?state=closed&labels=map%3Aintake&per_page=100"
    );
    expect(run.mock.calls[0][1]).toContain("GET");
  });

  it("uses GET-only gh calls, combines pages and hides provider errors", () => {
    const run = vi.fn(() => JSON.stringify([[issue], [{ ...issue, number: 43 }]]));
    const reader = createGhReader("owner/repository", run);
    expect(reader.issues()).toHaveLength(2);
    expect(run.mock.calls[0][0]).toBe("gh");
    expect(run.mock.calls[0][1]).toEqual(
      expect.arrayContaining(["--method", "GET", "--paginate", "--slurp"])
    );
    expect(() => createGhReader("../repository", run)).toThrow();
    const fail = createGhReader("owner/repository", () => {
      throw new Error("token=do-not-print");
    });
    expect(() => fail.issues()).toThrow("could not be read");
    try {
      fail.issues();
    } catch (error) {
      expect(error.message).not.toContain("do-not-print");
    }
    const oversized = createGhReader("owner/repository", () =>
      JSON.stringify([Array.from({ length: 101 }, () => issue)])
    );
    expect(() => oversized.issues()).toThrow("queue limits");
  });

  it("reads and validates the exact shared file for a map and Issue", () => {
    const points = demoProject.controlPoints;
    const submission = buildReviewSubmission({
      project: demoProject,
      points,
      analysis: analyzeGeoreference(points, 4000, 3000),
      issueNumber: 12,
      round: 1,
      image: { kind: "repository-review-copy", sha256: "a".repeat(64) },
      createdAt: "2026-01-01T00:00:00Z"
    });
    const bytes = Buffer.from(JSON.stringify(submission, null, 2));
    const run = vi.fn((_command, args) =>
      JSON.stringify(
        args.at(-1).endsWith("/branches/georeference-review-data")
          ? { name: "georeference-review-data" }
          : { type: "file", encoding: "base64", content: bytes.toString("base64") }
      )
    );
    const reader = createGhReader("owner/repository", run);
    expect(reader.repositorySubmission(12, demoProject.id).bytes).toEqual(bytes);
    expect(run.mock.calls[1][1].at(-1)).toBe(
      `/repos/owner/repository/contents/reviews/${demoProject.id}/issues/12/submission.json?ref=georeference-review-data`
    );
    expect(() => reader.repositorySubmission(13, demoProject.id)).toThrow(/different map or Issue/);
    const inaccessible = createGhReader("owner/repository", () => {
      const error = new Error("not found");
      error.stderr = "HTTP 404";
      throw error;
    });
    expect(() => inaccessible.repositorySubmission(12, demoProject.id)).toThrow(
      /branch is missing or inaccessible/
    );
  });
});
