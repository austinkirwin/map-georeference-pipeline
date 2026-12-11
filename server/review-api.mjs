/* global Response, URL */
import { Buffer } from "node:buffer";
import { createHash, timingSafeEqual } from "node:crypto";
import {
  ReviewSubmissionError,
  submitReviewSubmission
} from "../scripts/review-submission-service.mjs";

const MAX_BODY_BYTES = 1024 * 1024;
const ID_PATTERN = /^[a-f0-9]{64}$/;
const UUID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const MAX_CHAT_MESSAGES = 100;
const MAX_CHAT_TEXT_LENGTH = 20000;
const MAP_PATTERN = /^[a-z0-9][a-z0-9-]{1,80}$/;
const MAX_ISSUE_COMMENT_LENGTH = 16000;
const MAX_COMMENT_DEADLINE_MS = 5 * 60 * 1000;

function validateOrigin(value) {
  try {
    const url = new URL(value);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (
      (url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    )
      throw new Error();
    return url.origin;
  } catch {
    throw new Error("An exact HTTPS Pages origin is required.");
  }
}

function equalToken(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const first = Buffer.from(left, "utf8");
  const second = Buffer.from(right, "utf8");
  return first.length > 0 && first.length === second.length && timingSafeEqual(first, second);
}

/** Expose only review text and application-scoped IDs, never provider metadata. */
function safeChatSnapshot(snapshot, submissionId) {
  if (
    !snapshot ||
    typeof snapshot !== "object" ||
    Array.isArray(snapshot) ||
    !["queued", "running", "completed", "failed"].includes(snapshot.status) ||
    !Array.isArray(snapshot.messages) ||
    snapshot.messages.length > MAX_CHAT_MESSAGES ||
    !(
      snapshot.nextCursor === null ||
      (typeof snapshot.nextCursor === "string" && ID_PATTERN.test(snapshot.nextCursor))
    )
  )
    return undefined;
  const ids = new Set();
  const messages = [];
  for (const message of snapshot.messages) {
    if (
      !message ||
      typeof message !== "object" ||
      Array.isArray(message) ||
      typeof message.id !== "string" ||
      !message.id ||
      message.id.length > 256 ||
      ids.has(message.id) ||
      !["user", "assistant"].includes(message.role) ||
      typeof message.text !== "string" ||
      message.text.length > MAX_CHAT_TEXT_LENGTH
    )
      return undefined;
    ids.add(message.id);
    const id = createHash("sha256")
      .update("review-message-v1\0")
      .update(submissionId)
      .update("\0")
      .update(message.id)
      .digest("hex");
    messages.push({ id, role: message.role, text: message.text });
  }
  return { status: snapshot.status, messages, nextCursor: snapshot.nextCursor };
}

async function readJson(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) {
    throw new Error("invalid_body");
  }
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_BODY_BYTES)) {
    throw new Error("invalid_body");
  }
  const reader = request.body?.getReader();
  if (!reader) throw new Error("invalid_body");
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BODY_BYTES) throw new Error("invalid_body");
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error("invalid_body");
  return parsed;
}

/**
 * Creates an HTTP-facing handler around injected, server-only adapters. This
 * module is not a deployable service: signed sessions, authorization, durable
 * storage, chat ownership, handoff and Issue writes must be supplied by the
 * host. Production callers MUST use createRequestAdapters, which is invoked
 * only after authentication and binds any server-side credentials to that
 * one request, never to a mutable actor-wide token map. Legacy static adapter
 * injection exists for test compatibility and must not be used for a live
 * credential-bearing integration. authorizeChat MUST recheck current
 * repository permission and submission ownership for every read and send.
 * Chat adapters MUST enforce actor ownership before returning data and
 * map a 64-character hex application cursor to any provider-side cursor in
 * private storage; never return a raw provider cursor or session ID.
 * sendMessage MUST atomically bind each idempotency key to the authenticated
 * actor, submission and exact message in durable storage, reject conflicting
 * reuse, and reconcile uncertain outcomes before any retry. The host must
 * prevent duplicate or cross-user sends. No adapter has a default.
 */
export function createReviewApi({
  allowedOrigin,
  authenticate,
  createRequestAdapters,
  now = Date.now,
  submissionAdapters,
  authorizeChat,
  getChat,
  sendMessage
}) {
  const origin = validateOrigin(allowedOrigin);
  if (
    typeof authenticate !== "function" ||
    typeof now !== "function" ||
    (createRequestAdapters !== undefined && typeof createRequestAdapters !== "function") ||
    (createRequestAdapters && (submissionAdapters || authorizeChat || getChat || sendMessage)) ||
    (!createRequestAdapters &&
      (!submissionAdapters ||
        typeof authorizeChat !== "function" ||
        typeof getChat !== "function" ||
        typeof sendMessage !== "function"))
  ) {
    throw new Error("Review API adapters are not configured.");
  }

  return async function handleReviewRequest(request) {
    const headers = {
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
      Vary: "Origin"
    };
    function reply(status, payload) {
      return new Response(payload === undefined ? null : JSON.stringify(payload), {
        status,
        headers
      });
    }
    const requestOrigin = request.headers.get("origin");
    // Browsers can omit Origin on same-origin GETs. Accept that case only
    // when Fetch Metadata and the actual request URL both confirm the
    // configured Pages origin; writes always require Origin and CSRF.
    const sameOriginGet =
      request.method === "GET" &&
      requestOrigin === null &&
      request.headers.get("sec-fetch-site") === "same-origin" &&
      new URL(request.url).origin === origin;
    if (requestOrigin !== origin && !sameOriginGet) return reply(403, { error: "origin_denied" });
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Credentials"] = "true";
    if (request.method === "OPTIONS") {
      headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
      headers["Access-Control-Allow-Headers"] = "Content-Type, X-CSRF-Token, Idempotency-Key";
      return reply(204);
    }
    let session;
    try {
      session = await authenticate(request);
    } catch {
      return reply(401, { error: "authentication_required" });
    }
    if (
      !session ||
      typeof session.actorId !== "string" ||
      !session.actorId.trim() ||
      session.actorId.length > 256 ||
      typeof session.csrfToken !== "string" ||
      !/^[\x21-\x7e]{16,512}$/.test(session.csrfToken)
    ) {
      return reply(401, { error: "authentication_required" });
    }
    const requestUrl = new URL(request.url);
    const path = requestUrl.pathname;
    if (request.method === "GET" && path === "/v1/session") {
      return reply(200, { authenticated: true, csrfToken: session.csrfToken });
    }
    let requestAdapters;
    async function scopedAdapters() {
      if (!requestAdapters) {
        requestAdapters = createRequestAdapters
          ? Promise.resolve(createRequestAdapters({ request, actorId: session.actorId }))
          : Promise.resolve({ submissionAdapters, authorizeChat, getChat, sendMessage });
      }
      return requestAdapters;
    }
    const chat = /^\/v1\/review-sessions\/([a-f0-9]{64})(\/messages)?$/.exec(path);
    if (request.method === "GET" && chat && !chat[2]) {
      const cursors = requestUrl.searchParams.getAll("after");
      if (cursors.length > 1 || (cursors.length === 1 && !ID_PATTERN.test(cursors[0]))) {
        return reply(400, { error: "invalid_request" });
      }
      try {
        const adapters = await scopedAdapters();
        if (
          typeof adapters?.authorizeChat !== "function" ||
          typeof adapters?.getChat !== "function"
        )
          return reply(503, { error: "unavailable" });
        if (
          (await adapters.authorizeChat({
            actorId: session.actorId,
            submissionId: chat[1],
            action: "read"
          })) !== true
        )
          return reply(404, { error: "not_found" });
        const snapshot = await adapters.getChat({
          actorId: session.actorId,
          submissionId: chat[1],
          ...(cursors.length ? { after: cursors[0] } : {})
        });
        if (!snapshot) return reply(404, { error: "not_found" });
        const safeSnapshot = safeChatSnapshot(snapshot, chat[1]);
        return safeSnapshot ? reply(200, safeSnapshot) : reply(503, { error: "unavailable" });
      } catch {
        return reply(503, { error: "unavailable" });
      }
    }
    if (request.method !== "POST") return reply(404, { error: "not_found" });
    if (!equalToken(session.csrfToken, request.headers.get("x-csrf-token"))) {
      return reply(403, { error: "csrf_denied" });
    }
    const key = request.headers.get("idempotency-key") ?? "";
    if (!UUID_PATTERN.test(key)) return reply(400, { error: "invalid_request" });
    let body;
    try {
      body = await readJson(request);
    } catch {
      return reply(400, { error: "invalid_request" });
    }
    if (path === "/v1/issue-review-comments") {
      const currentTime = now();
      if (!Number.isSafeInteger(currentTime) || currentTime < 0)
        return reply(503, { error: "unavailable" });
      if (
        Object.keys(body).sort().join(",") !== "comment,expiresAt,issueNumber,mapId" ||
        typeof body.mapId !== "string" ||
        !MAP_PATTERN.test(body.mapId) ||
        !Number.isSafeInteger(body.issueNumber) ||
        body.issueNumber < 1 ||
        !Number.isSafeInteger(body.expiresAt) ||
        body.expiresAt <= currentTime ||
        body.expiresAt > currentTime + MAX_COMMENT_DEADLINE_MS ||
        typeof body.comment !== "string" ||
        body.comment.length > MAX_ISSUE_COMMENT_LENGTH ||
        !body.comment.startsWith(
          `<!-- georef-control-points:map=${body.mapId};issue=${body.issueNumber} -->\n`
        ) ||
        (body.comment.match(/<!--\s*georef-control-points:/gi) ?? []).length !== 1
      )
        return reply(400, { error: "invalid_request" });
      try {
        const adapters = await scopedAdapters();
        if (typeof adapters?.issueCommentPublisher !== "function")
          return reply(503, { error: "unavailable" });
        // The publisher must bind the authenticated actor, request-scoped token,
        // issue/map authorization, idempotency key and exact comment bytes in
        // durable storage before making any external write.
        const result = await adapters.issueCommentPublisher({
          actorId: session.actorId,
          mapId: body.mapId,
          issueNumber: body.issueNumber,
          comment: body.comment,
          expiresAt: body.expiresAt,
          idempotencyKey: key
        });
        if (
          result?.status === "posted" &&
          Number.isSafeInteger(result.commentId) &&
          result.commentId > 0
        )
          return reply(200, { status: "posted", commentId: result.commentId });
        if (result?.status === "conflict") return reply(409, { error: "idempotency_conflict" });
        if (result?.status === "forbidden") return reply(403, { error: "forbidden" });
        return reply(503, { error: "outcome_unknown" });
      } catch {
        return reply(503, { error: "outcome_unknown" });
      }
    }
    if (path === "/v1/review-submissions") {
      if (
        !body.submission ||
        typeof body.submission !== "object" ||
        Array.isArray(body.submission)
      ) {
        return reply(400, { error: "invalid_request" });
      }
      try {
        const adapters = await scopedAdapters();
        if (!adapters?.submissionAdapters) return reply(503, { error: "unavailable" });
        const result = await submitReviewSubmission(
          {
            request,
            submissionBytes: Buffer.from(JSON.stringify(body.submission)),
            idempotencyKey: key,
            closeRequested: body.closeRequested
          },
          {
            ...adapters.submissionAdapters,
            authenticateRequest: async () => ({ id: session.actorId })
          }
        );
        return reply(200, result);
      } catch (error) {
        const code = error instanceof ReviewSubmissionError ? error.code : "unavailable";
        const status =
          code === "forbidden"
            ? 403
            : code === "idempotency_conflict"
              ? 409
              : ["invalid_request", "invalid_submission"].includes(code)
                ? 400
                : 503;
        return reply(status, { error: code });
      }
    }
    if (chat && chat[2] && ID_PATTERN.test(chat[1])) {
      if (typeof body.message !== "string" || !body.message.trim() || body.message.length > 8000) {
        return reply(400, { error: "invalid_request" });
      }
      try {
        const adapters = await scopedAdapters();
        if (
          typeof adapters?.authorizeChat !== "function" ||
          typeof adapters?.sendMessage !== "function"
        )
          return reply(503, { error: "unavailable" });
        if (
          (await adapters.authorizeChat({
            actorId: session.actorId,
            submissionId: chat[1],
            action: "send"
          })) !== true
        )
          return reply(404, { error: "not_found" });
        const result = await adapters.sendMessage({
          actorId: session.actorId,
          submissionId: chat[1],
          message: body.message,
          idempotencyKey: key
        });
        return result?.accepted === true
          ? reply(202, { accepted: true })
          : reply(404, { error: "not_found" });
      } catch {
        return reply(503, { error: "unavailable" });
      }
    }
    return reply(404, { error: "not_found" });
  };
}
