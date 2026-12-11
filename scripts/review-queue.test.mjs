import { describe, expect, it, vi } from "vitest";
import {
  createGhReader,
  inspectIssue,
  latestReviewRequest,
  listReviewRequests,
  parseReviewQueueArguments
} from "./review-queue.mjs";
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
});
