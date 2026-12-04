import { Buffer } from "node:buffer";
import { describe, expect, it, vi } from "vitest";
import { submitReviewSubmission } from "./review-submission-service.mjs";

const key = "c706fbed-3ac3-4e81-9e40-96270ce50c29";
const draft = {
  format: "map-georeference-review-submission",
  version: "1.0",
  status: "draft",
  mapId: "sample-map",
  issueNumber: 42,
  round: 1,
  createdAt: "2026-12-01T12:00:00.000Z",
  image: { kind: "repository-review-copy", sha256: "ab".repeat(32) },
  reviewerGuidance: "Please review Fit 1.",
  pointData: {
    format: "map-georeference-point-data",
    status: "draft",
    map: { id: "sample-map", widthPx: 1000, heightPx: 800 },
    controlPoints: [
      {
        id: "p1",
        role: "fit",
        enabled: true,
        historicPixel: { x: 100, y: 200 },
        modernLocation: { longitude: -85.6, latitude: 42.9, crs: "EPSG:4326" }
      },
      {
        id: "p2",
        role: "check",
        enabled: true,
        historicPixel: { x: 300, y: 400 },
        modernLocation: { longitude: -85.5, latitude: 42.8, crs: "EPSG:4326" }
      }
    ]
  }
};
const bytes = (value = draft) => Buffer.from(JSON.stringify(value));
const request = (overrides = {}) => ({
  request: {},
  submissionBytes: bytes(),
  idempotencyKey: key,
  closeRequested: true,
  ...overrides
});

function fixture() {
  const stored = new Map();
  const queued = new Set();
  const closed = new Set();
  const externalEffects = { queued: 0, closed: 0 };
  const adapters = {
    repository: "owner/repo",
    authenticateRequest: vi.fn(async () => ({ id: "reviewer-1" })),
    authorizeIssue: vi.fn(async () => ({ allowed: true, mapMatches: true })),
    saveDraft: vi.fn(async (value) => {
      const prior = stored.get(value.submissionId);
      if (prior && prior !== value.contentDigest) return { status: "conflict" };
      stored.set(value.submissionId, value.contentDigest);
      return { status: prior ? "existing" : "stored", storageId: "private-storage-id" };
    }),
    enqueueReview: vi.fn(async ({ submissionId }) => {
      if (!queued.has(submissionId)) externalEffects.queued += 1;
      queued.add(submissionId);
      return {
        accepted: true,
        reviewInputsReady: true,
        delivered: true,
        receipt: "durable-chat-delivery-receipt",
        chatRef: "persisted-chat-id"
      };
    }),
    closeIssue: vi.fn(async ({ submissionId }) => {
      if (!closed.has(submissionId)) externalEffects.closed += 1;
      closed.add(submissionId);
      return { closed: true };
    })
  };
  return { adapters, externalEffects };
}

describe("review submission service core", () => {
  it("authorizes, stores and delivers the draft to a chat before closing", async () => {
    const { adapters, externalEffects } = fixture();
    const result = await submitReviewSubmission(request(), adapters);
    expect(result).toMatchObject({
      status: "accepted",
      issueState: "closed",
      deliveryState: "delivered"
    });
    expect(result.submissionId).toMatch(/^[a-f0-9]{64}$/);
    expect(adapters.authorizeIssue).toHaveBeenCalledWith({
      repository: "owner/repo",
      actorId: "reviewer-1",
      mapId: "sample-map",
      issueNumber: 42,
      round: 1
    });
    expect(adapters.saveDraft.mock.invocationCallOrder[0]).toBeLessThan(
      adapters.enqueueReview.mock.invocationCallOrder[0]
    );
    expect(adapters.enqueueReview.mock.invocationCallOrder[0]).toBeLessThan(
      adapters.closeIssue.mock.invocationCallOrder[0]
    );
    expect(externalEffects).toEqual({ queued: 1, closed: 1 });
    expect(adapters.enqueueReview.mock.calls[0][0]).not.toHaveProperty("submissionBytes");
  });

  it("requires explicit close intent and an authenticated, authorized map/Issue pairing before writes", async () => {
    const { adapters } = fixture();
    await expect(
      submitReviewSubmission(request({ closeRequested: undefined }), adapters)
    ).rejects.toMatchObject({ code: "invalid_request" });
    adapters.authenticateRequest.mockResolvedValueOnce(undefined);
    await expect(submitReviewSubmission(request(), adapters)).rejects.toMatchObject({
      code: "authentication_failed"
    });
    adapters.authorizeIssue.mockResolvedValueOnce({ allowed: true, mapMatches: false });
    await expect(submitReviewSubmission(request(), adapters)).rejects.toMatchObject({
      code: "forbidden"
    });
    expect(adapters.saveDraft).not.toHaveBeenCalled();
    expect(adapters.enqueueReview).not.toHaveBeenCalled();
    expect(adapters.closeIssue).not.toHaveBeenCalled();
    const result = await submitReviewSubmission(request({ closeRequested: false }), adapters);
    expect(result).toMatchObject({
      status: "accepted",
      deliveryState: "delivered",
      issueState: "unknown"
    });
    expect(adapters.closeIssue).not.toHaveBeenCalled();
  });

  it("does not close when durable storage or map-and-chat handoff is missing or uncertain", async () => {
    const { adapters } = fixture();
    adapters.saveDraft.mockRejectedValueOnce(new Error("private details"));
    const storage = await submitReviewSubmission(request(), adapters);
    expect(storage).toMatchObject({
      status: "partial",
      deliveryState: "unknown",
      issueState: "unknown"
    });
    expect(JSON.stringify(storage)).not.toContain("private details");
    expect(adapters.enqueueReview).not.toHaveBeenCalled();
    adapters.enqueueReview.mockResolvedValueOnce({
      accepted: true,
      reviewInputsReady: false,
      receipt: "incomplete"
    });
    const incomplete = await submitReviewSubmission(request(), adapters);
    expect(incomplete).toMatchObject({
      status: "partial",
      deliveryState: "unknown",
      issueState: "unknown"
    });
    adapters.enqueueReview.mockRejectedValueOnce(new Error("timeout"));
    const timeout = await submitReviewSubmission(request(), adapters);
    expect(timeout).toMatchObject({
      status: "partial",
      deliveryState: "unknown",
      issueState: "unknown"
    });
    expect(adapters.closeIssue).not.toHaveBeenCalled();
  });

  it("does not close when only queued or a delivered response lacks a persisted chat reference", async () => {
    const { adapters } = fixture();
    adapters.enqueueReview.mockResolvedValueOnce({
      accepted: true,
      reviewInputsReady: true,
      delivered: false,
      receipt: "queue-receipt"
    });
    expect(await submitReviewSubmission(request(), adapters)).toMatchObject({
      status: "partial",
      deliveryState: "queued",
      issueState: "unknown"
    });
    adapters.enqueueReview.mockResolvedValueOnce({
      accepted: true,
      reviewInputsReady: true,
      delivered: true,
      receipt: "delivery-receipt"
    });
    expect(await submitReviewSubmission(request(), adapters)).toMatchObject({
      status: "partial",
      deliveryState: "unknown",
      issueState: "unknown"
    });
    adapters.enqueueReview.mockResolvedValueOnce({
      accepted: true,
      reviewInputsReady: true,
      delivered: true,
      receipt: "delivery-receipt",
      chatRef: "   "
    });
    expect(await submitReviewSubmission(request(), adapters)).toMatchObject({
      status: "partial",
      deliveryState: "unknown",
      issueState: "unknown"
    });
    expect(adapters.closeIssue).not.toHaveBeenCalled();
  });

  it("reports uncertain closure without claiming the Issue is open or closed", async () => {
    const { adapters } = fixture();
    adapters.closeIssue.mockRejectedValueOnce(new Error("response lost"));
    const result = await submitReviewSubmission(request(), adapters);
    expect(result).toMatchObject({
      status: "partial",
      deliveryState: "delivered",
      issueState: "unknown"
    });
    expect(result.message).not.toContain("response lost");
  });

  it("deduplicates identical retries and rejects key reuse for changed data or close intent", async () => {
    const { adapters, externalEffects } = fixture();
    const first = await submitReviewSubmission(request(), adapters);
    const second = await submitReviewSubmission(request(), adapters);
    expect(first.submissionId).toBe(second.submissionId);
    expect(externalEffects).toEqual({ queued: 1, closed: 1 });
    await expect(
      submitReviewSubmission(
        request({ submissionBytes: bytes({ ...draft, reviewerGuidance: "Changed" }) }),
        adapters
      )
    ).rejects.toMatchObject({ code: "idempotency_conflict" });
    await expect(
      submitReviewSubmission(request({ closeRequested: false }), adapters)
    ).rejects.toMatchObject({ code: "idempotency_conflict" });
    expect(externalEffects).toEqual({ queued: 1, closed: 1 });
  });

  it("rejects malformed drafts, missing Issues and out-of-bounds coordinates", async () => {
    const { adapters } = fixture();
    for (const value of [
      { ...draft, issueNumber: null },
      { ...draft, reviewerGuidance: "x".repeat(2001) },
      {
        ...draft,
        pointData: {
          ...draft.pointData,
          controlPoints: [{ ...draft.pointData.controlPoints[0], historicPixel: { x: 1001, y: 5 } }]
        }
      },
      {
        ...draft,
        pointData: {
          ...draft.pointData,
          controlPoints: [draft.pointData.controlPoints[0], draft.pointData.controlPoints[0]]
        }
      }
    ]) {
      await expect(
        submitReviewSubmission(request({ submissionBytes: bytes(value) }), adapters)
      ).rejects.toMatchObject({ code: "invalid_submission" });
    }
    await expect(
      submitReviewSubmission(request({ idempotencyKey: "bad" }), adapters)
    ).rejects.toMatchObject({ code: "invalid_request" });
    expect(adapters.saveDraft).not.toHaveBeenCalled();
  });
});
