import type { buildReviewSubmission } from "./reviewSubmission";

export type ReviewSubmission = ReturnType<typeof buildReviewSubmission>;
export type ReviewService = { state: "ready"; origin: string } | { state: "missing" | "invalid" };

export interface FrozenReviewRequest {
  /** Exact body retained for a safe retry after an uncertain response. */
  body: string;
  idempotencyKey: string;
  mapId: string;
  issueNumber: number;
  origin: string;
}

export interface ReviewReceipt {
  status: "accepted" | "partial";
  submissionId: string;
  issueState: "closed" | "unknown";
  deliveryState: "delivered" | "queued" | "failed" | "unknown";
}

export type HandoffResult =
  | { kind: "receipt"; receipt: ReviewReceipt }
  | { kind: "authentication" }
  | { kind: "authentication-after-post" }
  | { kind: "unavailable" }
  | { kind: "indeterminate" };

export type ReviewServiceSession =
  { kind: "ready"; csrfToken: string } | { kind: "authentication" } | { kind: "unavailable" };

/** Only an origin can be configured: no embedded credentials, path, query or fragment. */
export function resolveReviewService(raw: string | undefined): ReviewService {
  if (!raw?.trim()) return { state: "missing" };
  try {
    const url = new URL(raw.trim());
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (
      (url.protocol !== "https:" && !(url.protocol === "http:" && local)) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    )
      return { state: "invalid" };
    return { state: "ready", origin: url.origin };
  } catch {
    return { state: "invalid" };
  }
}

/** Freeze a single explicit submit-and-close action for possible exact retries. */
export function freezeReviewRequest(
  submission: ReviewSubmission,
  idempotencyKey: string,
  serviceOrigin: string
): FrozenReviewRequest {
  const service = resolveReviewService(serviceOrigin);
  if (
    submission.format !== "map-georeference-review-submission" ||
    submission.status !== "draft" ||
    !/^[a-z0-9][a-z0-9-]{1,80}$/.test(submission.mapId) ||
    submission.pointData.map.id !== submission.mapId ||
    !Number.isSafeInteger(submission.issueNumber) ||
    (submission.issueNumber ?? 0) < 1 ||
    service.state !== "ready"
  )
    throw new Error("A draft and valid Issue number are required.");
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)
  ) {
    throw new Error("A secure request identifier is required.");
  }
  if (service.state !== "ready" || submission.issueNumber === null) {
    throw new Error("A valid review service and Issue number are required.");
  }
  return {
    body: JSON.stringify({ submission, closeRequested: true }),
    idempotencyKey,
    mapId: submission.mapId,
    issueNumber: submission.issueNumber,
    origin: service.origin
  };
}

export function isSameReviewRequest(
  request: FrozenReviewRequest,
  mapId: string,
  issueNumber: number | undefined,
  serviceOrigin: string | undefined
): boolean {
  return (
    request.mapId === mapId &&
    request.issueNumber === issueNumber &&
    request.origin === serviceOrigin
  );
}

function parseReceipt(value: unknown): ReviewReceipt | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (
    (record.status !== "accepted" && record.status !== "partial") ||
    typeof record.submissionId !== "string" ||
    !/^[a-f0-9]{64}$/.test(record.submissionId) ||
    (record.issueState !== "closed" && record.issueState !== "unknown") ||
    (record.deliveryState !== "delivered" &&
      record.deliveryState !== "queued" &&
      record.deliveryState !== "failed" &&
      record.deliveryState !== "unknown") ||
    (record.issueState === "closed" && record.deliveryState !== "delivered") ||
    (record.status === "accepted" &&
      (record.issueState !== "closed" || record.deliveryState !== "delivered"))
  )
    return undefined;
  return {
    status: record.status,
    submissionId: record.submissionId,
    issueState: record.issueState,
    deliveryState: record.deliveryState
  };
}

/** The server must authenticate the cookie and return a short-lived CSRF token. */
export async function getReviewServiceSession(
  origin: string,
  fetchImplementation: typeof fetch = fetch
): Promise<ReviewServiceSession> {
  const service = resolveReviewService(origin);
  if (service.state !== "ready") return { kind: "unavailable" };
  let session: Response;
  try {
    session = await fetchImplementation(`${service.origin}/v1/session`, {
      method: "GET",
      credentials: "include",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer"
    });
  } catch {
    return { kind: "unavailable" };
  }
  if (session.status === 401 || session.status === 403) return { kind: "authentication" };
  if (!session.ok) return { kind: "unavailable" };
  let csrfToken: unknown;
  try {
    const sessionData: unknown = await session.json();
    if (typeof sessionData !== "object" || sessionData === null || Array.isArray(sessionData)) {
      return { kind: "unavailable" };
    }
    const data = sessionData as Record<string, unknown>;
    if (data.authenticated !== true) return { kind: "authentication" };
    csrfToken = data.csrfToken;
  } catch {
    return { kind: "unavailable" };
  }
  if (typeof csrfToken !== "string" || !/^[\x21-\x7e]{16,512}$/.test(csrfToken)) {
    return { kind: "unavailable" };
  }
  return { kind: "ready", csrfToken };
}

/** A failed POST is indeterminate: the service may have accepted the request. */
export async function sendReviewRequest(
  origin: string,
  request: FrozenReviewRequest,
  fetchImplementation: typeof fetch = fetch
): Promise<HandoffResult> {
  const service = resolveReviewService(origin);
  if (service.state !== "ready" || service.origin !== request.origin)
    return { kind: "unavailable" };
  const session = await getReviewServiceSession(service.origin, fetchImplementation);
  if (session.kind !== "ready") return session;
  try {
    const response = await fetchImplementation(`${service.origin}/v1/review-submissions`, {
      method: "POST",
      credentials: "include",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": session.csrfToken,
        "Idempotency-Key": request.idempotencyKey
      },
      body: request.body
    });
    // Even an error response may follow a server-side write, so do not infer
    // that an Issue is still open or that a queue write did not happen.
    if (response.status === 401 || response.status === 403) {
      return { kind: "authentication-after-post" };
    }
    if (!response.ok) return { kind: "indeterminate" };
    const receipt = parseReceipt(await response.json());
    return receipt ? { kind: "receipt", receipt } : { kind: "indeterminate" };
  } catch {
    return { kind: "indeterminate" };
  }
}
