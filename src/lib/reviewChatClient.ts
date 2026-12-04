import { getReviewServiceSession, resolveReviewService } from "./reviewHandoffClient";

export const MAX_CHAT_MESSAGE_LENGTH = 8000;
const MAX_CHAT_MESSAGES = 100;
const MAX_RESPONSE_TEXT_LENGTH = 20000;
const SUBMISSION_ID = /^[a-f0-9]{64}$/;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface ReviewChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
}

export interface ReviewChatSnapshot {
  status: "queued" | "running" | "completed" | "failed";
  messages: ReviewChatMessage[];
  nextCursor: string | null;
}

export type ReviewChatReadResult =
  { kind: "snapshot"; snapshot: ReviewChatSnapshot } | { kind: "authentication" | "unavailable" };

export type ReviewChatSendResult =
  { kind: "accepted" } | { kind: "authentication" | "unavailable" | "indeterminate" };

export interface FrozenChatMessage {
  origin: string;
  submissionId: string;
  idempotencyKey: string;
  body: string;
}

function parseSnapshot(value: unknown): ReviewChatSnapshot | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (
    typeof record.status !== "string" ||
    !["queued", "running", "completed", "failed"].includes(record.status) ||
    !Array.isArray(record.messages) ||
    record.messages.length > MAX_CHAT_MESSAGES ||
    !(
      record.nextCursor === null ||
      (typeof record.nextCursor === "string" && SUBMISSION_ID.test(record.nextCursor))
    )
  )
    return undefined;
  const messages: ReviewChatMessage[] = [];
  const ids = new Set<string>();
  for (const value of record.messages) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    const message = value as Record<string, unknown>;
    if (
      typeof message.id !== "string" ||
      !SUBMISSION_ID.test(message.id) ||
      ids.has(message.id) ||
      (message.role !== "user" && message.role !== "assistant") ||
      typeof message.text !== "string" ||
      message.text.length > MAX_RESPONSE_TEXT_LENGTH
    )
      return undefined;
    ids.add(message.id);
    messages.push({ id: message.id, role: message.role, text: message.text });
  }
  return {
    status: record.status as ReviewChatSnapshot["status"],
    messages,
    nextCursor: record.nextCursor as string | null
  };
}

/** Retrieve review messages only from the configured authenticated service. */
export async function getReviewChat(
  origin: string,
  submissionId: string,
  fetchImplementation: typeof fetch = fetch,
  after?: string
): Promise<ReviewChatReadResult> {
  const service = resolveReviewService(origin);
  if (
    service.state !== "ready" ||
    !SUBMISSION_ID.test(submissionId) ||
    (after !== undefined && !SUBMISSION_ID.test(after))
  ) {
    return { kind: "unavailable" };
  }
  const session = await getReviewServiceSession(service.origin, fetchImplementation);
  if (session.kind !== "ready") return session;
  try {
    const query = after ? `?${new URLSearchParams({ after }).toString()}` : "";
    const response = await fetchImplementation(
      `${service.origin}/v1/review-sessions/${submissionId}${query}`,
      {
        method: "GET",
        credentials: "include",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer"
      }
    );
    if (response.status === 401 || response.status === 403) return { kind: "authentication" };
    if (!response.ok) return { kind: "unavailable" };
    const snapshot = parseSnapshot(await response.json());
    return snapshot ? { kind: "snapshot", snapshot } : { kind: "unavailable" };
  } catch {
    return { kind: "unavailable" };
  }
}

/** Freeze the exact message and destination so retries cannot send changed text. */
export function freezeChatMessage(
  origin: string,
  submissionId: string,
  message: string,
  idempotencyKey: string
): FrozenChatMessage {
  const service = resolveReviewService(origin);
  if (
    service.state !== "ready" ||
    !SUBMISSION_ID.test(submissionId) ||
    !message.trim() ||
    message.length > MAX_CHAT_MESSAGE_LENGTH ||
    !UUID_V4.test(idempotencyKey)
  )
    throw new Error("A valid review, message, and request identifier are required.");
  return {
    origin: service.origin,
    submissionId,
    idempotencyKey,
    body: JSON.stringify({ message })
  };
}

/** Accepted means queued by the service, not that an AI response completed. */
export async function sendReviewChatMessage(
  origin: string,
  submissionId: string,
  frozen: FrozenChatMessage,
  fetchImplementation: typeof fetch = fetch
): Promise<ReviewChatSendResult> {
  const service = resolveReviewService(origin);
  if (
    service.state !== "ready" ||
    !SUBMISSION_ID.test(submissionId) ||
    service.origin !== frozen.origin ||
    submissionId !== frozen.submissionId ||
    !UUID_V4.test(frozen.idempotencyKey) ||
    typeof frozen.body !== "string" ||
    frozen.body.length > MAX_CHAT_MESSAGE_LENGTH * 6 + 32
  )
    return { kind: "unavailable" };
  try {
    const body: unknown = JSON.parse(frozen.body);
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return { kind: "unavailable" };
    }
    const record = body as Record<string, unknown>;
    if (
      Object.keys(record).length !== 1 ||
      typeof record.message !== "string" ||
      !record.message.trim() ||
      record.message.length > MAX_CHAT_MESSAGE_LENGTH
    )
      return { kind: "unavailable" };
  } catch {
    return { kind: "unavailable" };
  }
  const session = await getReviewServiceSession(service.origin, fetchImplementation);
  if (session.kind !== "ready") return session;
  try {
    const response = await fetchImplementation(
      `${service.origin}/v1/review-sessions/${submissionId}/messages`,
      {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": session.csrfToken,
          "Idempotency-Key": frozen.idempotencyKey
        },
        body: frozen.body
      }
    );
    // The server might have committed the message before a failed response.
    if (!response.ok) return { kind: "indeterminate" };
    const value: unknown = await response.json();
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return { kind: "indeterminate" };
    }
    return (value as Record<string, unknown>).accepted === true
      ? { kind: "accepted" }
      : { kind: "indeterminate" };
  } catch {
    return { kind: "indeterminate" };
  }
}
