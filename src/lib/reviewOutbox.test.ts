import { describe, expect, it } from "vitest";
import { demoProject } from "../data/demoProject";
import { analyzeGeoreference } from "./georeference";
import { freezeReviewRequest } from "./reviewHandoffClient";
import { buildReviewSubmission } from "./reviewSubmission";
import { openReviewOutbox, ReviewOutbox } from "./reviewOutbox";

// A minimal asynchronous transaction mock; the real IndexedDB host is still
// required for browser-level storage and eviction verification.
class FakeTransaction {
  oncomplete?: () => void;
  onabort?: () => void;
  onerror?: () => void;
  error = null;
  pending = 0;
  aborted = false;
  constructor(private readonly rows: Map<string, unknown>) {}
  abort() {
    this.aborted = true;
    queueMicrotask(() => this.onabort?.());
  }
  request<T>(operation: () => T) {
    const result = { result: undefined as T, onsuccess: undefined as (() => void) | undefined };
    this.pending += 1;
    queueMicrotask(() => {
      if (this.aborted) return;
      result.result = operation();
      result.onsuccess?.();
      this.pending -= 1;
      queueMicrotask(() => {
        if (!this.pending && !this.aborted) this.oncomplete?.();
      });
    });
    return result;
  }
  objectStore() {
    return {
      get: (key: string) => this.request(() => structuredClone(this.rows.get(key))),
      getAll: () => this.request(() => structuredClone([...this.rows.values()])),
      count: () => this.request(() => this.rows.size),
      add: (entry: { key: string }) =>
        this.request(() => this.rows.set(entry.key, structuredClone(entry))),
      put: (entry: { key: string }) =>
        this.request(() => this.rows.set(entry.key, structuredClone(entry))),
      delete: (key: string) => this.request(() => this.rows.delete(key))
    };
  }
}

function fakeOutbox() {
  const rows = new Map<string, unknown>();
  const database = {
    transaction: () => new FakeTransaction(rows),
    close: () => undefined
  } as unknown as IDBDatabase;
  return { outbox: new ReviewOutbox(database), rows };
}

const actor = "a".repeat(64);
const other = "b".repeat(64);
const id = "12345678-1234-4234-8234-123456789abc";
const submission = buildReviewSubmission({
  project: demoProject,
  points: demoProject.controlPoints,
  analysis: analyzeGeoreference(demoProject.controlPoints, 4000, 3000),
  issueNumber: 12,
  round: 1,
  image: { kind: "repository-review-copy" }
});
const request = freezeReviewRequest(submission, id, "https://review.example");

describe("browser review outbox", () => {
  it("stores a frozen request exactly once and binds it to the reviewer", async () => {
    const { outbox } = fakeOutbox();
    expect(await outbox.enqueue(request, actor)).toBe("saved");
    expect(await outbox.enqueue(request, actor)).toBe("existing");
    expect((await outbox.list(actor))[0].request).toEqual(request);
    expect(await outbox.list(other)).toEqual([]);
    await expect(outbox.enqueue(request, other)).rejects.toThrow("different draft");
    await expect(outbox.markAttempting(id, other)).rejects.toThrow("not found");
    const modified = freezeReviewRequest({ ...submission, round: 2 }, id, request.origin);
    await expect(outbox.enqueue(modified, actor)).rejects.toThrow("different draft");
  });

  it("preserves an ambiguous attempt across failed retries until confirmation", async () => {
    const { outbox } = fakeOutbox();
    await outbox.enqueue(request, actor);
    await outbox.markAttempting(id, actor);
    await expect(outbox.markAttempting(id, actor)).rejects.toThrow("already in progress");
    expect((await outbox.recordOutcome(id, actor, { kind: "indeterminate" })).state).toBe(
      "needs-check"
    );
    await expect(outbox.markAttempting(id, actor)).rejects.toThrow("Check the previous");
    await outbox.markAttempting(id, actor, true);
    expect((await outbox.recordOutcome(id, actor, { kind: "unavailable" })).state).toBe(
      "needs-check"
    );
    await expect(outbox.discard(id, actor)).rejects.toThrow("Confirm the service state");
    await outbox.markAttempting(id, actor, true);
    const result = await outbox.recordOutcome(id, actor, {
      kind: "receipt",
      receipt: {
        status: "accepted",
        issueState: "closed",
        deliveryState: "delivered",
        submissionId: "c".repeat(64)
      }
    });
    expect(result.state).toBe("confirmed");
    await expect(outbox.markAttempting(id, actor)).rejects.toThrow("confirmed request");
    await outbox.discard(id, actor);
    expect(await outbox.list(actor)).toEqual([]);
  });

  it("requires reconciliation after an interrupted attempt and rejects private image payloads", async () => {
    const { outbox } = fakeOutbox();
    const local = freezeReviewRequest(
      { ...submission, image: { ...submission.image, kind: "local-review-copy" } },
      id,
      request.origin
    );
    await expect(outbox.enqueue(local, actor)).rejects.toThrow("repository-image");
    const injected = JSON.parse(request.body);
    injected.submission.image.base64 = "raw scan";
    await expect(
      outbox.enqueue({ ...request, body: JSON.stringify(injected) }, actor)
    ).rejects.toThrow();
    const credential = JSON.parse(request.body);
    credential.submission.pointData.map.source.access_token = "not-for-browser-storage";
    await expect(
      outbox.enqueue({ ...request, body: JSON.stringify(credential) }, actor)
    ).rejects.toThrow();
    await expect(outbox.enqueue(request, "unverified")).rejects.toThrow("reviewer binding");
    await outbox.enqueue(request, actor);
    await outbox.markAttempting(id, actor);
    expect((await outbox.markInterruptedForReview(id, actor)).state).toBe("needs-check");
    await outbox.discard(id, actor, true);
  });

  it("fails closed for corrupt stored state and unavailable browser storage", async () => {
    const { outbox, rows } = fakeOutbox();
    await outbox.enqueue(request, actor);
    const record = rows.get(id) as { hasUncertainAttempt: boolean; state: string };
    record.state = "needs-check";
    record.hasUncertainAttempt = false;
    await expect(outbox.list(actor)).rejects.toThrow("invalid");
    await expect(outbox.enqueue(request, actor)).rejects.toThrow("invalid");
    await expect(outbox.markAttempting(id, actor, true)).rejects.toThrow("invalid");
    await expect(openReviewOutbox(undefined)).rejects.toThrow("unavailable");
  });

  it("rejects an additional request when the local outbox is full", async () => {
    const { outbox } = fakeOutbox();
    for (let index = 0; index < 25; index += 1) {
      const key = `12345678-1234-4234-8234-${index.toString(16).padStart(12, "0")}`;
      await outbox.enqueue(freezeReviewRequest(submission, key, request.origin), actor);
    }
    const extra = freezeReviewRequest(submission, id, request.origin);
    await expect(outbox.enqueue(extra, actor)).rejects.toThrow("outbox is full");
    expect(await outbox.list(actor)).toHaveLength(25);
  });

  it("allows point IDs that resemble secret field names while refusing nested credential data", async () => {
    const { outbox } = fakeOutbox();
    const draft = {
      ...submission,
      pointData: {
        ...submission.pointData,
        provisionalAnalysis: {
          ...submission.pointData.provisionalAnalysis,
          residualMetersByPointId: { secret: 1.2 }
        }
      }
    };
    const prepared = freezeReviewRequest(draft, id, request.origin);
    expect(await outbox.enqueue(prepared, actor)).toBe("saved");
    const injected = JSON.parse(request.body);
    injected.submission.pointData.provisionalAnalysis.residualMetersByPointId = {
      point: { token: "not-for-storage" }
    };
    const otherKey = "22345678-1234-4234-8234-123456789abc";
    await expect(
      outbox.enqueue(
        { ...request, idempotencyKey: otherKey, body: JSON.stringify(injected) },
        actor
      )
    ).rejects.toThrow();
  });
});
