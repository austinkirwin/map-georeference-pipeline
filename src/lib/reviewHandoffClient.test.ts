import { describe, expect, it, vi } from "vitest";
import { demoProject } from "../data/demoProject";
import { analyzeGeoreference } from "./georeference";
import { buildReviewSubmission } from "./reviewSubmission";
import {
  freezeReviewRequest,
  isSameReviewRequest,
  resolveReviewService,
  sendReviewRequest
} from "./reviewHandoffClient";

const submission = buildReviewSubmission({
  project: demoProject,
  points: demoProject.controlPoints,
  analysis: analyzeGeoreference(demoProject.controlPoints, 4000, 3000),
  issueNumber: 42,
  round: 1,
  image: { kind: "repository-review-copy", sha256: "aa".repeat(32) },
  reviewerGuidance: "Check fit point 2.",
  createdAt: "2026-01-01T00:00:00.000Z"
});
const key = "00112233-4455-4677-8899-aabbccddeeff";
const origin = "https://review.example.org";
const session = {
  ok: true,
  status: 200,
  json: async () => ({ authenticated: true, csrfToken: "abcdefghijklmnopqrstuvwxyz123456" })
};
const receipt = {
  status: "accepted",
  submissionId: "ab".repeat(32),
  issueState: "closed",
  deliveryState: "delivered"
};

describe("optional review handoff client", () => {
  it("requires an HTTPS origin without embedded credentials or URL parameters", () => {
    expect(resolveReviewService(undefined)).toEqual({ state: "missing" });
    expect(resolveReviewService("https://review.example.org/")).toEqual({
      state: "ready",
      origin: "https://review.example.org"
    });
    expect(resolveReviewService("http://localhost:8787").state).toBe("ready");
    for (const url of [
      "http://review.example.org",
      "https://user:pass@review.example.org",
      "https://review.example.org/path",
      "https://review.example.org/?secret=value",
      "https://review.example.org/#fragment"
    ])
      expect(resolveReviewService(url).state).toBe("invalid");
  });

  it("freezes explicit close intent and prevents a request without an Issue", () => {
    const frozen = freezeReviewRequest(submission, key, origin);
    const body = JSON.parse(frozen.body);
    expect(body.closeRequested).toBe(true);
    expect(body.submission.issueNumber).toBe(42);
    expect(body.submission.reviewerGuidance).toBe("Check fit point 2.");
    expect(() => freezeReviewRequest({ ...submission, issueNumber: null }, key, origin)).toThrow();
    expect(() => freezeReviewRequest(submission, "not-a-uuid", origin)).toThrow();
  });

  it("prevents reusing an uncertain request for a different map, Issue or service", async () => {
    const frozen = freezeReviewRequest(submission, key, origin);
    expect(isSameReviewRequest(frozen, submission.mapId, 42, origin)).toBe(true);
    expect(isSameReviewRequest(frozen, "other-map", 42, origin)).toBe(false);
    expect(isSameReviewRequest(frozen, submission.mapId, 99, origin)).toBe(false);
    expect(isSameReviewRequest(frozen, submission.mapId, 42, "https://other.example.org")).toBe(
      false
    );
    const fetcher = vi.fn();
    expect(await sendReviewRequest("https://other.example.org", frozen, fetcher)).toEqual({
      kind: "unavailable"
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("uses a cookie session and ephemeral CSRF token before an explicit submission", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(session)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => receipt
      });
    const frozen = freezeReviewRequest(submission, key, origin);
    const result = await sendReviewRequest("https://review.example.org", frozen, fetcher);
    expect(result).toEqual({ kind: "receipt", receipt });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0][0]).toBe("https://review.example.org/v1/session");
    expect(fetcher.mock.calls[0][1]).toMatchObject({ method: "GET", credentials: "include" });
    expect(fetcher.mock.calls[1][0]).toBe("https://review.example.org/v1/review-submissions");
    expect(fetcher.mock.calls[1][1]).toMatchObject({
      method: "POST",
      credentials: "include",
      redirect: "error",
      body: frozen.body,
      headers: { "Idempotency-Key": key, "X-CSRF-Token": "abcdefghijklmnopqrstuvwxyz123456" }
    });
    expect(frozen.body).not.toContain("abcdefghijklmnopqrstuvwxyz123456");
  });

  it("never posts if the session is unauthenticated or missing CSRF", async () => {
    const frozen = freezeReviewRequest(submission, key, origin);
    for (const reply of [
      { ok: false, status: 401 },
      { ok: true, status: 200, json: async () => ({ authenticated: false }) },
      { ok: true, status: 200, json: async () => ({ authenticated: true, csrfToken: "bad" }) }
    ]) {
      const fetcher = vi.fn().mockResolvedValue(reply);
      const result = await sendReviewRequest("https://review.example.org", frozen, fetcher);
      expect(["authentication", "unavailable"]).toContain(result.kind);
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
  });

  it("does not infer success from malformed receipts or a lost POST response", async () => {
    const frozen = freezeReviewRequest(submission, key, origin);
    for (const reply of [
      { ok: true, status: 200, json: async () => ({ status: "accepted" }) },
      { ok: true, status: 200, json: async () => ({ ...receipt, deliveryState: "queued" }) },
      { ok: true, status: 200, json: async () => ({ ...receipt, issueState: "unknown" }) },
      { ok: false, status: 500 }
    ]) {
      const fetcher = vi.fn().mockResolvedValueOnce(session).mockResolvedValueOnce(reply);
      expect(await sendReviewRequest("https://review.example.org", frozen, fetcher)).toEqual({
        kind: "indeterminate"
      });
    }
    const fetcher = vi.fn().mockResolvedValueOnce(session).mockRejectedValueOnce(new Error("lost"));
    expect(await sendReviewRequest("https://review.example.org", frozen, fetcher)).toEqual({
      kind: "indeterminate"
    });
  });

  it("reports a rejected POST session without claiming Issue state", async () => {
    const frozen = freezeReviewRequest(submission, key, origin);
    const fetcher = vi.fn().mockResolvedValueOnce(session).mockResolvedValueOnce({
      ok: false,
      status: 403
    });
    expect(await sendReviewRequest(origin, frozen, fetcher)).toEqual({
      kind: "authentication-after-post"
    });
  });

  it("preserves partial outcomes and exact idempotency data on retry", async () => {
    const partial = { ...receipt, status: "partial", issueState: "unknown" };
    const frozen = freezeReviewRequest(submission, key, origin);
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(session)
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => partial })
      .mockResolvedValueOnce(session)
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => partial });
    const first = await sendReviewRequest("https://review.example.org", frozen, fetcher);
    const second = await sendReviewRequest("https://review.example.org", frozen, fetcher);
    expect(first).toEqual({ kind: "receipt", receipt: partial });
    expect(second).toEqual(first);
    expect(fetcher.mock.calls[1][1].body).toBe(fetcher.mock.calls[3][1].body);
    expect(fetcher.mock.calls[1][1].headers["Idempotency-Key"]).toBe(key);
    expect(fetcher.mock.calls[3][1].headers["Idempotency-Key"]).toBe(key);
  });

  it("reports an unconfirmed queued handoff without claiming a closed Issue", async () => {
    const queued = {
      ...receipt,
      status: "partial",
      issueState: "unknown",
      deliveryState: "queued"
    };
    const frozen = freezeReviewRequest(submission, key, origin);
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(session)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => queued
      });
    expect(await sendReviewRequest(origin, frozen, fetcher)).toEqual({
      kind: "receipt",
      receipt: queued
    });
  });
});
