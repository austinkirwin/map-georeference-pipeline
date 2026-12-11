/** Browser-to-helper protocol for an explicit Issue comment submission.
 * The helper origin is public configuration, never a GitHub credential.
 * The helper must independently authenticate and authorize the reviewer. */
const MAP_ID = /^[a-z0-9][a-z0-9-]{1,80}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_COMMENT = 16000;
const HANDOFF_TIMEOUT_MS = 5 * 60 * 1000;
const HELPER_SUBMIT_WINDOW_MS = 4 * 60 * 1000;
const ATTEMPT_KEY = "georef-comment-attempt-pending-v1";

export interface CommentDraft {
  mapId: string;
  issueNumber: number;
  reviewRound: number;
  comment: string;
}

export type CommentHandoffResult = "posted" | "rejected" | "unknown" | "popup-blocked" | "not-sent";

/** Only an HTTPS origin with no user info, path, query, or fragment is accepted. */
export function reviewHelperOrigin(config: string | undefined): string | undefined {
  if (!config || config !== config.trim()) return undefined;
  try {
    const url = new URL(config);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    )
      return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

function validDraft(draft: CommentDraft): boolean {
  return (
    MAP_ID.test(draft.mapId) &&
    Number.isSafeInteger(draft.issueNumber) &&
    draft.issueNumber > 0 &&
    Number.isSafeInteger(draft.reviewRound) &&
    draft.reviewRound > 0 &&
    draft.reviewRound <= 9999 &&
    typeof draft.comment === "string" &&
    draft.comment.length <= MAX_COMMENT &&
    draft.comment.startsWith(
      `<!-- georef-control-points:map=${draft.mapId};issue=${draft.issueNumber} -->\n`
    )
  );
}

function exactRecord(value: unknown, keys: string[]): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join(",") === [...keys].sort().join(",")
  );
}

/**
 * A per-tab marker contains only the map ID and Issue number, never comment
 * content or credentials. It is written before opening the helper so a reload
 * cannot silently repeat an uncertain post.
 * Storage can be blocked by the browser; callers must fail closed in that case.
 */
export function hasUnresolvedCommentAttempt(storage: Storage): boolean {
  return storage.getItem(ATTEMPT_KEY) !== null;
}

export function unresolvedCommentTarget(
  storage: Storage
): Pick<CommentDraft, "mapId" | "issueNumber"> | undefined {
  const raw = storage.getItem(ATTEMPT_KEY);
  if (!raw || raw.length > 256) return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    if (
      exactRecord(value, ["mapId", "issueNumber"]) &&
      typeof value.mapId === "string" &&
      MAP_ID.test(value.mapId) &&
      typeof value.issueNumber === "number" &&
      Number.isSafeInteger(value.issueNumber) &&
      value.issueNumber > 0
    )
      return { mapId: value.mapId, issueNumber: value.issueNumber };
  } catch {
    /* A malformed marker still blocks submission until reviewed. */
  }
  return undefined;
}

export function markCommentAttempt(
  storage: Storage,
  target: Pick<CommentDraft, "mapId" | "issueNumber">
): void {
  if (hasUnresolvedCommentAttempt(storage))
    throw new Error("An earlier submission needs checking.");
  if (
    !MAP_ID.test(target.mapId) ||
    !Number.isSafeInteger(target.issueNumber) ||
    target.issueNumber < 1
  )
    throw new Error("Invalid Issue context.");
  const encoded = JSON.stringify({ mapId: target.mapId, issueNumber: target.issueNumber });
  storage.setItem(ATTEMPT_KEY, encoded);
  if (storage.getItem(ATTEMPT_KEY) !== encoded)
    throw new Error("Submission protection is unavailable.");
}

export function clearCommentAttempt(storage: Storage): void {
  storage.removeItem(ATTEMPT_KEY);
  if (hasUnresolvedCommentAttempt(storage))
    throw new Error("Submission protection is unavailable.");
}

/**
 * Open the trusted helper in a top-level window so its authentication cookies
 * remain first-party. The comment is sent once, only after an exact-origin,
 * exact-window ready message. It is never included in the URL. Ambiguous
 * outcomes must be reconciled by the human before another submission.
 */
export function sendCommentToHelper(
  origin: string,
  draft: CommentDraft,
  host: Window = window
): Promise<CommentHandoffResult> {
  if (reviewHelperOrigin(origin) !== origin || !validDraft(draft))
    throw new Error("Invalid review helper or draft.");
  if (typeof host.crypto?.randomUUID !== "function")
    throw new Error("Secure review handoff is unavailable in this browser.");
  const nonce = host.crypto.randomUUID();
  if (!UUID.test(nonce)) throw new Error("Secure review handoff is unavailable in this browser.");
  // The helper refuses new writes after this earlier deadline. That prevents a
  // stale helper from starting a write after the opener has timed out and the
  // reviewer has checked the Issue. The helper also bounds its POST timeout.
  const expiresAt = Date.now() + HELPER_SUBMIT_WINDOW_MS;

  return new Promise((resolve) => {
    let sent = false;
    let popup: Window | null = null;
    let done = false;
    let timer = 0;
    let monitor = 0;
    const finish = (result: CommentHandoffResult) => {
      if (done) return;
      done = true;
      host.removeEventListener("message", onMessage);
      host.clearTimeout(timer);
      host.clearInterval(monitor);
      // A helper left open during a timeout must not later submit after the
      // reviewer reconciles and retries. Closing is best-effort: an in-flight
      // write may still succeed, so the result remains unknown.
      try {
        popup?.close();
      } catch {
        // The reviewer is asked to close any remaining helper window manually.
      }
      resolve(result);
    };
    const onMessage = (event: MessageEvent) => {
      if (!popup || event.origin !== origin || event.source !== popup) return;
      const data: unknown = event.data;
      if (
        exactRecord(data, ["type", "version"]) &&
        data.type === "georef-helper-ready" &&
        data.version === 1
      ) {
        if (sent) return;
        try {
          // Set first so a synchronous failure is treated conservatively.
          sent = true;
          popup.postMessage(
            { type: "georef-submit-comment", version: 1, nonce, expiresAt, ...draft },
            origin
          );
        } catch {
          finish("unknown");
        }
        return;
      }
      if (
        sent &&
        exactRecord(data, ["type", "version", "nonce", "status"]) &&
        data.type === "georef-comment-result" &&
        data.version === 1 &&
        data.nonce === nonce &&
        (data.status === "posted" || data.status === "rejected" || data.status === "unknown")
      )
        finish(data.status);
    };
    host.addEventListener("message", onMessage);
    try {
      popup = host.open(origin + "/review/comment", "_blank", "popup,width=640,height=760");
    } catch {
      finish("popup-blocked");
      return;
    }
    if (!popup) {
      finish("popup-blocked");
      return;
    }
    timer = host.setTimeout(() => finish(sent ? "unknown" : "not-sent"), HANDOFF_TIMEOUT_MS);
    monitor = host.setInterval(() => {
      if (popup?.closed) finish(sent ? "unknown" : "not-sent");
    }, 500);
  });
}
