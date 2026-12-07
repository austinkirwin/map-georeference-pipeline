import {
  freezeReviewRequest,
  resolveReviewService,
  type FrozenReviewRequest,
  type HandoffResult,
  type ReviewSubmission
} from "./reviewHandoffClient";

const DATABASE_NAME = "map-georeference-review-outbox";
const STORE_NAME = "requests";
const MAX_RECORDS = 25;
const MAX_REQUEST_BYTES = 1024 * 1024;
const ACTOR_BINDING = /^[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FORBIDDEN_FIELDS =
  /^(?:password|secret|access[_-]?token|refresh[_-]?token|api[_-]?key|authorization|cookie|csrf[_-]?token|credentials?|image[_-]?bytes|base64)$/i;

export type OutboxState = "waiting" | "attempting" | "needs-check" | "confirmed";
export interface ReviewOutboxEntry {
  key: string;
  actorBinding: string;
  request: FrozenReviewRequest;
  state: OutboxState;
  hasUncertainAttempt: boolean;
  createdAt: string;
}

/** No token, cookie, local image, or browser-provided identity is stored here.
 * The actor binding MUST come from the authenticated service, and MUST be
 * rechecked against a fresh service session before any replay. Untrusted
 * browser storage does not authorize a submission. */
function checkedEntry(request: FrozenReviewRequest, actorBinding: string): ReviewOutboxEntry {
  if (!ACTOR_BINDING.test(actorBinding))
    throw new Error("A verified reviewer binding is required.");
  const service = resolveReviewService(request.origin);
  if (
    service.state !== "ready" ||
    service.origin !== request.origin ||
    !UUID.test(request.idempotencyKey) ||
    typeof request.body !== "string" ||
    new TextEncoder().encode(request.body).length > MAX_REQUEST_BYTES
  )
    throw new Error("The review request is invalid.");
  let parsed: { submission?: ReviewSubmission; closeRequested?: unknown };
  try {
    parsed = JSON.parse(request.body) as typeof parsed;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      Object.keys(parsed).sort().join(",") !== "closeRequested,submission" ||
      parsed.closeRequested !== true ||
      !parsed.submission ||
      parsed.submission.image?.kind !== "repository-review-copy" ||
      Object.keys(parsed.submission.image).some(
        (key) => !["kind", "sha256", "note"].includes(key)
      ) ||
      containsForbiddenField(parsed.submission)
    )
      throw new Error("invalid body");
    // Only the exact canonical frozen body is accepted; extra outer fields,
    // credentials and image uploads cannot be attached to the envelope.
    const frozen = freezeReviewRequest(parsed.submission, request.idempotencyKey, request.origin);
    if (
      frozen.body !== request.body ||
      frozen.mapId !== request.mapId ||
      frozen.issueNumber !== request.issueNumber
    )
      throw new Error("mismatch");
  } catch {
    throw new Error("Only a matching repository-image review draft can be queued.");
  }
  return {
    key: request.idempotencyKey.toLowerCase(),
    actorBinding,
    request: {
      body: request.body,
      idempotencyKey: request.idempotencyKey,
      mapId: request.mapId,
      issueNumber: request.issueNumber,
      origin: request.origin
    },
    state: "waiting",
    hasUncertainAttempt: false,
    createdAt: new Date().toISOString()
  };
}

function containsForbiddenField(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(([key, child]) => {
    // Residuals are keyed by reviewer-selected point IDs, not field names.
    // Require numeric values without treating an ID such as "secret" as a
    // credential field or allowing nested credential-bearing objects.
    if (key === "residualMetersByPointId") {
      return (
        !child ||
        typeof child !== "object" ||
        Array.isArray(child) ||
        Object.values(child).some(
          (residual) => typeof residual !== "number" || !Number.isFinite(residual)
        )
      );
    }
    return FORBIDDEN_FIELDS.test(key) || containsForbiddenField(child);
  });
}

function assertStoredEntry(entry: ReviewOutboxEntry): void {
  const checked = checkedEntry(entry.request, entry.actorBinding);
  if (
    entry.key !== checked.key ||
    !["waiting", "attempting", "needs-check", "confirmed"].includes(entry.state) ||
    typeof entry.hasUncertainAttempt !== "boolean" ||
    (entry.state === "needs-check" && !entry.hasUncertainAttempt) ||
    typeof entry.createdAt !== "string" ||
    !Number.isFinite(Date.parse(entry.createdAt))
  )
    throw new Error("The stored review request is invalid.");
}

function complete<T>(transaction: IDBTransaction, value: () => T): Promise<T> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => {
      try {
        resolve(value());
      } catch (error) {
        reject(error);
      }
    };
    transaction.onabort = () => reject(transaction.error ?? new Error("Outbox storage failed."));
    transaction.onerror = () => {
      /* onabort reports the transaction failure */
    };
  });
}

/** Open an isolated local queue. Browser storage can be unavailable or evicted;
 * callers must handle errors and offer a downloadable backup. */
export function openReviewOutbox(
  factory: IDBFactory | undefined = globalThis.indexedDB
): Promise<ReviewOutbox> {
  return new Promise((resolve, reject) => {
    if (!factory) {
      reject(new Error("Outbox storage is unavailable."));
      return;
    }
    let settled = false;
    const request = factory.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE_NAME, { keyPath: "key" });
    };
    request.onerror = () => {
      settled = true;
      reject(request.error ?? new Error("Outbox storage is unavailable."));
    };
    request.onblocked = () => {
      settled = true;
      reject(new Error("Outbox storage upgrade is blocked."));
    };
    request.onsuccess = () => {
      if (settled) {
        request.result.close();
        return;
      }
      settled = true;
      request.result.onversionchange = () => request.result.close();
      resolve(new ReviewOutbox(request.result));
    };
  });
}

export class ReviewOutbox {
  constructor(private readonly database: IDBDatabase) {}

  /** Transactionally add an immutable request. Existing IDs can only be
   * reused with the identical body, destination, metadata and actor. */
  async enqueue(request: FrozenReviewRequest, actorBinding: string): Promise<"saved" | "existing"> {
    const entry = checkedEntry(request, actorBinding);
    const transaction = this.database.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    let result: "saved" | "existing" = "saved";
    let problem: Error | undefined;
    const get = store.get(entry.key);
    get.onsuccess = () => {
      const old = get.result as ReviewOutboxEntry | undefined;
      if (old) {
        try {
          assertStoredEntry(old);
        } catch {
          problem = new Error("The stored review request is invalid.");
          transaction.abort();
          return;
        }
        if (
          old.actorBinding !== entry.actorBinding ||
          JSON.stringify(old.request) !== JSON.stringify(entry.request)
        ) {
          problem = new Error("This request ID is already bound to a different draft.");
          transaction.abort();
        } else result = "existing";
        return;
      }
      const count = store.count();
      count.onsuccess = () => {
        if (count.result >= MAX_RECORDS) {
          problem = new Error("The local review outbox is full.");
          transaction.abort();
        } else store.add(entry);
      };
    };
    try {
      return await complete(transaction, () => result);
    } catch (error) {
      throw problem ?? error;
    }
  }

  /** Results are filtered for the server-verified actor; IndexedDB itself is
   * not a security boundary between people using the same browser profile. */
  async list(actorBinding: string): Promise<ReviewOutboxEntry[]> {
    if (!ACTOR_BINDING.test(actorBinding))
      throw new Error("A verified reviewer binding is required.");
    const transaction = this.database.transaction(STORE_NAME, "readonly");
    const request = transaction.objectStore(STORE_NAME).getAll();
    return complete(transaction, () => {
      const entries = (request.result as ReviewOutboxEntry[]).filter(
        (entry) => entry && entry.actorBinding === actorBinding
      );
      for (const entry of entries) assertStoredEntry(entry);
      return entries;
    });
  }

  /** Persist intent BEFORE network I/O; interrupted attempts remain ambiguous. */
  async markAttempting(
    key: string,
    actorBinding: string,
    acknowledgeUncertain = false
  ): Promise<ReviewOutboxEntry> {
    return this.update(key, actorBinding, (entry) => {
      if (entry.state === "confirmed") throw new Error("A confirmed request cannot be retried.");
      if (entry.state === "attempting")
        throw new Error("A submission attempt is already in progress or needs reconciliation.");
      if (entry.state === "needs-check" && !acknowledgeUncertain)
        throw new Error("Check the previous attempt before retrying.");
      return { ...entry, state: "attempting" };
    });
  }

  /** After a tab crash, a human must explicitly resolve an abandoned attempt;
   * there is no safe client-only way to know whether its POST reached Render. */
  async markInterruptedForReview(key: string, actorBinding: string): Promise<ReviewOutboxEntry> {
    return this.update(key, actorBinding, (entry) => {
      if (entry.state !== "attempting") throw new Error("No interrupted attempt is recorded.");
      return { ...entry, state: "needs-check", hasUncertainAttempt: true };
    });
  }

  /** No failure after a POST is treated as proof it was not accepted. */
  async recordOutcome(
    key: string,
    actorBinding: string,
    result: HandoffResult
  ): Promise<ReviewOutboxEntry> {
    return this.update(key, actorBinding, (entry) => {
      if (entry.state !== "attempting") throw new Error("No submission attempt is in progress.");
      const confirmed =
        result.kind === "receipt" &&
        result.receipt.status === "accepted" &&
        result.receipt.deliveryState === "delivered" &&
        result.receipt.issueState === "closed";
      const unsent = result.kind === "unavailable" || result.kind === "authentication";
      return {
        ...entry,
        state: confirmed
          ? "confirmed"
          : unsent && !entry.hasUncertainAttempt
            ? "waiting"
            : "needs-check",
        hasUncertainAttempt: !confirmed && (entry.hasUncertainAttempt || !unsent)
      };
    });
  }

  /** Deletion is explicitly user-initiated; acknowledgement is required if an
   * attempt could have reached the server. This never cancels server work. */
  async discard(key: string, actorBinding: string, acknowledgeUncertain = false): Promise<void> {
    await this.update(key, actorBinding, (entry) => {
      if ((entry.state === "attempting" || entry.state === "needs-check") && !acknowledgeUncertain)
        throw new Error("Confirm the service state before removing this request.");
      return undefined;
    });
  }

  private async update(
    key: string,
    actorBinding: string,
    change: (entry: ReviewOutboxEntry) => ReviewOutboxEntry | undefined
  ): Promise<ReviewOutboxEntry> {
    if (!UUID.test(key) || !ACTOR_BINDING.test(actorBinding))
      throw new Error("Invalid outbox identity.");
    const transaction = this.database.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    const request = store.get(key.toLowerCase());
    let updated: ReviewOutboxEntry | undefined;
    let problem: Error | undefined;
    request.onsuccess = () => {
      try {
        const entry = request.result as ReviewOutboxEntry | undefined;
        if (!entry || entry.actorBinding !== actorBinding)
          throw new Error("Review request not found.");
        // Treat IndexedDB contents as untrusted before allowing a replay.
        assertStoredEntry(entry);
        updated = change(entry);
        if (updated) store.put(updated);
        else store.delete(entry.key);
      } catch (error) {
        problem = error instanceof Error ? error : new Error("Invalid outbox entry.");
        transaction.abort();
      }
    };
    try {
      return await complete(transaction, () => updated as ReviewOutboxEntry);
    } catch (error) {
      throw problem ?? error;
    }
  }

  close(): void {
    this.database.close();
  }
}
