import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { validateReviewSubmission } from "./dropbox-review-submit.mjs";

const UUID_V4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const MAX_GUIDANCE_LENGTH = 2000;
const MAX_POINTS = 2000;
const MAX_MERCATOR_LATITUDE = 85.0511287798;

export class ReviewSubmissionError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ReviewSubmissionError";
    this.code = code;
  }
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireAdapters(adapters) {
  if (
    !isRecord(adapters) ||
    typeof adapters.repository !== "string" ||
    !REPOSITORY.test(adapters.repository)
  ) {
    throw new ReviewSubmissionError("not_configured", "The review service is not configured.");
  }
  for (const name of [
    "authenticateRequest",
    "authorizeIssue",
    "saveDraft",
    "enqueueReview",
    "closeIssue"
  ]) {
    if (typeof adapters[name] !== "function") {
      throw new ReviewSubmissionError("not_configured", "The review service is not configured.");
    }
  }
}

function digest(...values) {
  const hash = createHash("sha256");
  for (const value of values) {
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value, "utf8");
    hash.update(String(bytes.length));
    hash.update(":");
    hash.update(bytes);
  }
  return hash.digest("hex");
}

/** Validate numerical point data without interpreting free text as instructions. */
function validatePointData(draft) {
  const data = draft.pointData;
  const map = data.map;
  if (
    !Number.isSafeInteger(map.widthPx) ||
    map.widthPx < 1 ||
    !Number.isSafeInteger(map.heightPx) ||
    map.heightPx < 1 ||
    data.controlPoints.length > MAX_POINTS ||
    (draft.reviewerGuidance !== undefined &&
      (typeof draft.reviewerGuidance !== "string" ||
        draft.reviewerGuidance.length > MAX_GUIDANCE_LENGTH))
  ) {
    throw new ReviewSubmissionError(
      "invalid_submission",
      "The review submission has invalid point data."
    );
  }
  const ids = new Set();
  for (const point of data.controlPoints) {
    if (
      !isRecord(point) ||
      typeof point.id !== "string" ||
      !point.id ||
      point.id.length > 256 ||
      ids.has(point.id) ||
      !["fit", "check"].includes(point.role) ||
      typeof point.enabled !== "boolean" ||
      !isRecord(point.historicPixel) ||
      !Number.isFinite(point.historicPixel.x) ||
      !Number.isFinite(point.historicPixel.y) ||
      point.historicPixel.x < 0 ||
      point.historicPixel.y < 0 ||
      point.historicPixel.x > map.widthPx ||
      point.historicPixel.y > map.heightPx ||
      !isRecord(point.modernLocation) ||
      point.modernLocation.crs !== "EPSG:4326" ||
      !Number.isFinite(point.modernLocation.longitude) ||
      Math.abs(point.modernLocation.longitude) > 180 ||
      !Number.isFinite(point.modernLocation.latitude) ||
      Math.abs(point.modernLocation.latitude) > MAX_MERCATOR_LATITUDE
    ) {
      throw new ReviewSubmissionError(
        "invalid_submission",
        "The review submission has invalid point data."
      );
    }
    ids.add(point.id);
  }
}

/**
 * Orchestrate a human-requested review submission. This is a service core,
 * not an HTTP endpoint, a GitHub client, a chat integration, or a deployment.
 *
 * The HTTP integration MUST bound the outer request before parsing and pass
 * only the UTF-8 bytes of the submission object as submissionBytes. The
 * authenticateRequest adapter MUST verify the signed session, exact allowed
 * origin and CSRF protection; it must derive actor.id server-side. The
 * authorizeIssue adapter MUST confirm the user's permission to act on the
 * configured repository and verify the Issue's map binding from trusted
 * repository records, not from the request body alone.
 *
 * saveDraft MUST atomically bind submissionId to contentDigest, actor, the
 * close intent and immutable bytes, returning conflict for any reuse with
 * different data. It must durably persist before reporting stored/existing.
 * enqueueReview MUST be durable and idempotent by submissionId, and may only
 * attest reviewInputsReady when an authorized destination and the relevant
 * image and point data are actually available to the review recipient. It
 * MUST report delivered:true and a durable chatRef only once the target chat
 * has accepted the review inputs; a queue receipt alone does not authorize
 * Issue closure.
 * closeIssue MUST be separate from model analysis and durably idempotent by
 * submissionId: replaying a completed request must not re-close an Issue that
 * was later reopened. Ambiguous network outcomes require reconciliation,
 * not blind closure retries. None of these adapters has a default.
 */
export async function submitReviewSubmission(
  { request, submissionBytes, idempotencyKey, closeRequested },
  adapters
) {
  requireAdapters(adapters);
  if (typeof idempotencyKey !== "string" || !UUID_V4.test(idempotencyKey)) {
    throw new ReviewSubmissionError("invalid_request", "A valid idempotency key is required.");
  }
  if (typeof closeRequested !== "boolean") {
    throw new ReviewSubmissionError("invalid_request", "An explicit close choice is required.");
  }

  let actor;
  try {
    actor = await adapters.authenticateRequest(request);
  } catch {
    throw new ReviewSubmissionError(
      "authentication_failed",
      "The reviewer could not be authenticated."
    );
  }
  if (
    !isRecord(actor) ||
    typeof actor.id !== "string" ||
    !actor.id.trim() ||
    actor.id.length > 256
  ) {
    throw new ReviewSubmissionError(
      "authentication_failed",
      "The reviewer could not be authenticated."
    );
  }

  let metadata;
  let draft;
  try {
    metadata = validateReviewSubmission(submissionBytes);
    draft = JSON.parse(submissionBytes.toString("utf8"));
    validatePointData(draft);
  } catch {
    throw new ReviewSubmissionError("invalid_submission", "The review submission is invalid.");
  }
  if (metadata.issueNumber === null) {
    throw new ReviewSubmissionError(
      "invalid_submission",
      "The review submission must identify an Issue."
    );
  }

  const context = {
    repository: adapters.repository,
    actorId: actor.id,
    issueNumber: metadata.issueNumber,
    mapId: metadata.mapId,
    round: metadata.round
  };
  let authorization;
  try {
    authorization = await adapters.authorizeIssue(context);
  } catch {
    throw new ReviewSubmissionError("authorization_failed", "The Issue could not be authorized.");
  }
  if (
    !isRecord(authorization) ||
    authorization.allowed !== true ||
    authorization.mapMatches !== true
  ) {
    throw new ReviewSubmissionError(
      "forbidden",
      "The reviewer cannot submit for this map and Issue."
    );
  }

  const key = idempotencyKey.toLowerCase();
  const submissionId = digest(adapters.repository.toLowerCase(), actor.id, key);
  const contentDigest = digest(submissionBytes, closeRequested ? "close" : "leave-open");
  let saved;
  try {
    saved = await adapters.saveDraft({
      ...context,
      submissionId,
      contentDigest,
      closeRequested,
      submissionBytes
    });
  } catch {
    return {
      status: "partial",
      submissionId,
      issueState: "unknown",
      deliveryState: "unknown",
      message: "Draft storage could not be confirmed; no Issue close was attempted."
    };
  }
  if (saved?.status === "conflict") {
    throw new ReviewSubmissionError(
      "idempotency_conflict",
      "This key was already used for a different request."
    );
  }
  if (
    !isRecord(saved) ||
    !["stored", "existing"].includes(saved.status) ||
    typeof saved.storageId !== "string" ||
    !saved.storageId.trim() ||
    saved.storageId.length > 512
  ) {
    return {
      status: "partial",
      submissionId,
      issueState: "unknown",
      deliveryState: "unknown",
      message: "Draft storage could not be confirmed; no Issue close was attempted."
    };
  }

  let handoff;
  try {
    handoff = await adapters.enqueueReview({
      ...context,
      submissionId,
      storageId: saved.storageId
    });
  } catch {
    return {
      status: "partial",
      submissionId,
      issueState: "unknown",
      deliveryState: "unknown",
      message: "Review handoff could not be confirmed; no Issue close was attempted."
    };
  }
  if (
    !isRecord(handoff) ||
    handoff.accepted !== true ||
    handoff.reviewInputsReady !== true ||
    typeof handoff.receipt !== "string" ||
    !handoff.receipt.trim() ||
    handoff.receipt.length > 512
  ) {
    return {
      status: "partial",
      submissionId,
      issueState: "unknown",
      deliveryState: handoff?.accepted === false ? "failed" : "unknown",
      message:
        "Review handoff was not confirmed with the required map and point data; no Issue close was attempted."
    };
  }
  const delivered =
    handoff.delivered === true &&
    typeof handoff.chatRef === "string" &&
    handoff.chatRef.trim().length > 0 &&
    handoff.chatRef.length <= 512;
  if (!delivered) {
    return {
      status: closeRequested ? "partial" : "accepted",
      submissionId,
      issueState: "unknown",
      deliveryState: handoff.delivered === true ? "unknown" : "queued",
      message: closeRequested
        ? "Review queued, but delivery to the review chat is not confirmed; no Issue close was attempted."
        : "Review queued; Issue closure was not requested."
    };
  }

  if (!closeRequested) {
    return {
      status: "accepted",
      submissionId,
      issueState: "unknown",
      deliveryState: "delivered",
      message: "Review delivered to the chat; Issue closure was not requested."
    };
  }

  try {
    const result = await adapters.closeIssue({
      ...context,
      submissionId,
      handoffReceipt: handoff.receipt,
      chatRef: handoff.chatRef
    });
    if (isRecord(result) && result.closed === true) {
      return { status: "accepted", submissionId, issueState: "closed", deliveryState: "delivered" };
    }
  } catch {
    // A network timeout may have occurred after GitHub applied the closure.
  }
  return {
    status: "partial",
    submissionId,
    issueState: "unknown",
    deliveryState: "delivered",
    message: "Review delivered to the chat, but the Issue closure could not be confirmed."
  };
}
