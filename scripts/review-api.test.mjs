/* global Headers, Request */
import { describe, expect, it, vi } from "vitest";
import { createReviewApi } from "../server/review-api.mjs";

const origin = "https://pages.example";
const api = "https://api.example";
const csrfToken = "abcdefghijklmnopqrstuvwxyz123456";
const key = "00112233-4455-4677-8899-aabbccddeeff";
const submissionId = "ab".repeat(32);
const submission = {
  format: "map-georeference-review-submission",
  version: "1.0",
  status: "draft",
  mapId: "sample-map",
  issueNumber: 42,
  round: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  image: { kind: "repository-review-copy", sha256: "aa".repeat(32) },
  pointData: {
    format: "map-georeference-point-data",
    status: "draft",
    map: { id: "sample-map", widthPx: 1000, heightPx: 800 },
    controlPoints: [
      {
        id: "fit-1",
        role: "fit",
        enabled: true,
        historicPixel: { x: 100, y: 200 },
        modernLocation: { longitude: -85.6, latitude: 42.9, crs: "EPSG:4326" }
      }
    ]
  }
};

function fixture() {
  const state = { actor: "reviewer-1", delivery: "queued" };
  const stored = new Map();
  const closed = new Set();
  const effects = { closes: 0 };
  const authenticate = vi.fn(async () => ({ actorId: state.actor, csrfToken }));
  const submissionAdapters = {
    repository: "owner/repo",
    authorizeIssue: vi.fn(async () => ({ allowed: true, mapMatches: true })),
    saveDraft: vi.fn(async (input) => {
      const existing = stored.get(input.submissionId);
      if (existing && existing !== input.contentDigest) return { status: "conflict" };
      stored.set(input.submissionId, input.contentDigest);
      return { status: existing ? "existing" : "stored", storageId: "private-draft" };
    }),
    enqueueReview: vi.fn(async () => ({
      accepted: true,
      reviewInputsReady: true,
      receipt: "private-receipt",
      delivered: state.delivery === "delivered",
      ...(state.delivery === "delivered" ? { chatRef: "private-chat-reference" } : {})
    })),
    closeIssue: vi.fn(async ({ submissionId: id }) => {
      if (!closed.has(id)) effects.closes += 1;
      closed.add(id);
      return { closed: true };
    })
  };
  const getChat = vi.fn(async ({ actorId }) =>
    actorId === "reviewer-1"
      ? {
          status: "running",
          messages: [{ id: "m1", role: "assistant", text: "Review in progress" }],
          nextCursor: null
        }
      : undefined
  );
  const sendMessage = vi.fn(async ({ actorId }) => ({ accepted: actorId === "reviewer-1" }));
  const handle = createReviewApi({
    allowedOrigin: origin,
    authenticate,
    submissionAdapters,
    getChat,
    sendMessage
  });
  return { state, effects, authenticate, submissionAdapters, getChat, sendMessage, handle };
}

function request(
  path,
  {
    method = "GET",
    requestOrigin = origin,
    body,
    csrf = csrfToken,
    idempotency = key,
    headers = {}
  } = {}
) {
  const resultHeaders = new Headers(headers);
  if (requestOrigin !== null) resultHeaders.set("Origin", requestOrigin);
  if (method === "POST") {
    resultHeaders.set("Content-Type", "application/json");
    if (csrf !== null) resultHeaders.set("X-CSRF-Token", csrf);
    if (idempotency !== null) resultHeaders.set("Idempotency-Key", idempotency);
  }
  return new Request(api + path, {
    method,
    headers: resultHeaders,
    ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {})
  });
}

describe("review API transport", () => {
  it("rejects other origins before authentication and allows trusted CORS preflight", async () => {
    const { handle, authenticate } = fixture();
    const denied = await handle(
      request("/v1/session", { requestOrigin: "https://attacker.example" })
    );
    expect(denied.status).toBe(403);
    expect(denied.headers.get("access-control-allow-origin")).toBeNull();
    expect(authenticate).not.toHaveBeenCalled();
    const preflight = await handle(request("/v1/review-submissions", { method: "OPTIONS" }));
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(origin);
    expect(preflight.headers.get("access-control-allow-credentials")).toBe("true");
    expect(authenticate).not.toHaveBeenCalled();
  });

  it("exposes only the authenticated session and permits an actual same-origin GET without Origin", async () => {
    const { handle, authenticate } = fixture();
    const session = await handle(request("/v1/session"));
    expect(session.status).toBe(200);
    expect(session.headers.get("cache-control")).toBe("no-store");
    expect(await session.json()).toEqual({ authenticated: true, csrfToken });
    authenticate.mockResolvedValueOnce({ actorId: "   ", csrfToken });
    expect((await handle(request("/v1/session"))).status).toBe(401);
    const sameOrigin = createReviewApi({
      allowedOrigin: api,
      authenticate: async () => ({ actorId: "r", csrfToken }),
      submissionAdapters: {},
      getChat: async () => null,
      sendMessage: async () => null
    });
    const browserGet = request("/v1/session", {
      requestOrigin: null,
      headers: { "Sec-Fetch-Site": "same-origin" }
    });
    expect((await sameOrigin(browserGet)).status).toBe(200);
    expect((await sameOrigin(request("/v1/session", { requestOrigin: null }))).status).toBe(403);
    expect(
      (
        await sameOrigin(
          request("/v1/session", {
            requestOrigin: null,
            headers: { "Sec-Fetch-Site": "cross-site" }
          })
        )
      ).status
    ).toBe(403);
  });

  it("requires session, CSRF, a valid key, and a bounded JSON body before writing", async () => {
    const { handle, authenticate, submissionAdapters } = fixture();
    authenticate.mockRejectedValueOnce(new Error("secret details"));
    const failedSession = await handle(
      request("/v1/review-submissions", {
        method: "POST",
        body: { submission, closeRequested: true }
      })
    );
    expect(failedSession.status).toBe(401);
    expect(await failedSession.text()).not.toContain("secret details");
    for (const args of [
      { csrf: "wrong", body: { submission, closeRequested: true } },
      { idempotency: "invalid", body: { submission, closeRequested: true } },
      { body: "not-json" },
      { body: { closeRequested: true } },
      { body: JSON.stringify({ value: "x".repeat(1024 * 1024) }) }
    ]) {
      const response = await handle(request("/v1/review-submissions", { method: "POST", ...args }));
      expect([400, 403]).toContain(response.status);
    }
    expect(submissionAdapters.saveDraft).not.toHaveBeenCalled();
    expect(submissionAdapters.closeIssue).not.toHaveBeenCalled();
  });

  it("does not close on queueing alone, then closes after verified delivery without duplicate closes", async () => {
    const { handle, state, effects } = fixture();
    const body = { submission, closeRequested: true };
    const queued = await handle(request("/v1/review-submissions", { method: "POST", body }));
    expect(await queued.json()).toMatchObject({
      status: "partial",
      deliveryState: "queued",
      issueState: "unknown"
    });
    expect(effects.closes).toBe(0);
    state.delivery = "delivered";
    const delivered = await handle(request("/v1/review-submissions", { method: "POST", body }));
    const receipt = await delivered.json();
    expect(receipt).toMatchObject({
      status: "accepted",
      deliveryState: "delivered",
      issueState: "closed"
    });
    expect(JSON.stringify(receipt)).not.toContain("private-chat-reference");
    const replay = await handle(request("/v1/review-submissions", { method: "POST", body }));
    expect(await replay.json()).toMatchObject({ submissionId: receipt.submissionId });
    expect(effects.closes).toBe(1);
    const conflict = await handle(
      request("/v1/review-submissions", {
        method: "POST",
        body: { submission: { ...submission, round: 2 }, closeRequested: true }
      })
    );
    expect(conflict.status).toBe(409);
    expect(effects.closes).toBe(1);
  });

  it("rejects a reviewer without permission before saving or queueing a submission", async () => {
    const { handle, submissionAdapters } = fixture();
    submissionAdapters.authorizeIssue.mockResolvedValueOnce({ allowed: false, mapMatches: true });
    const response = await handle(
      request("/v1/review-submissions", {
        method: "POST",
        body: { submission, closeRequested: true }
      })
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "forbidden" });
    expect(submissionAdapters.saveDraft).not.toHaveBeenCalled();
    expect(submissionAdapters.enqueueReview).not.toHaveBeenCalled();
    expect(submissionAdapters.closeIssue).not.toHaveBeenCalled();
  });

  it("passes actor identity to chat adapters and hides chats from unauthorized actors", async () => {
    const { handle, state, getChat, sendMessage } = fixture();
    const path = `/v1/review-sessions/${submissionId}`;
    const snapshot = await handle(request(path));
    expect(snapshot.status).toBe(200);
    expect(getChat).toHaveBeenCalledWith({ actorId: "reviewer-1", submissionId });
    const message = "Please check Fit 2.";
    const sent = await handle(request(path + "/messages", { method: "POST", body: { message } }));
    expect(sent.status).toBe(202);
    expect(await sent.json()).toEqual({ accepted: true });
    expect(sendMessage).toHaveBeenCalledWith({
      actorId: "reviewer-1",
      submissionId,
      message,
      idempotencyKey: key
    });
    state.actor = "someone-else";
    expect((await handle(request(path))).status).toBe(404);
    expect(
      (await handle(request(path + "/messages", { method: "POST", body: { message } }))).status
    ).toBe(404);
    expect(
      (await handle(request(path + "/messages", { method: "POST", body: { message: " " } }))).status
    ).toBe(400);
  });

  it("filters provider metadata, maps message IDs and accepts only private application cursors", async () => {
    const { handle, getChat } = fixture();
    const cursor = "cd".repeat(32);
    getChat.mockResolvedValueOnce({
      status: "completed",
      sessionId: "provider-session-secret",
      accessToken: "provider-token-secret",
      messages: [
        {
          id: "provider-message-id",
          role: "assistant",
          text: "Draft only",
          metadata: "private-metadata"
        }
      ],
      nextCursor: cursor
    });
    const response = await handle(request(`/v1/review-sessions/${submissionId}?after=${cursor}`));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({
      status: "completed",
      messages: [
        { id: expect.stringMatching(/^[a-f0-9]{64}$/), role: "assistant", text: "Draft only" }
      ],
      nextCursor: cursor
    });
    expect(JSON.stringify(body)).not.toContain("provider-");
    expect(JSON.stringify(body)).not.toContain("private-metadata");
    expect(getChat).toHaveBeenCalledWith({ actorId: "reviewer-1", submissionId, after: cursor });
    const badCursor = await handle(
      request(`/v1/review-sessions/${submissionId}?after=provider-session-id`)
    );
    expect(badCursor.status).toBe(400);
    expect(getChat).toHaveBeenCalledTimes(1);
  });

  it("fails closed on malformed, excessive, or provider-cursor snapshots", async () => {
    const { handle, getChat } = fixture();
    for (const snapshot of [
      { status: "completed", messages: [], nextCursor: "provider-session-id" },
      {
        status: "completed",
        messages: [{ id: "a", role: "assistant", text: "x".repeat(20001) }],
        nextCursor: null
      },
      {
        status: "completed",
        messages: Array.from({ length: 101 }, (_, i) => ({
          id: `${i}`,
          role: "assistant",
          text: "x"
        })),
        nextCursor: null
      },
      {
        status: "completed",
        messages: [
          { id: "same", role: "user", text: "a" },
          { id: "same", role: "assistant", text: "b" }
        ],
        nextCursor: null
      },
      {
        status: "completed",
        messages: [{ id: "a", role: "system", text: "private" }],
        nextCursor: null
      }
    ]) {
      getChat.mockResolvedValueOnce(snapshot);
      const response = await handle(request(`/v1/review-sessions/${submissionId}`));
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "unavailable" });
    }
  });

  it("does not return private adapter errors in HTTP responses", async () => {
    const { handle, getChat } = fixture();
    getChat.mockRejectedValueOnce(new Error("PRIVATE_ACCESS_TOKEN"));
    const response = await handle(request(`/v1/review-sessions/${submissionId}`));
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("PRIVATE_ACCESS_TOKEN");
  });
});
