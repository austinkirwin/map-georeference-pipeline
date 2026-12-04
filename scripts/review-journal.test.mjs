import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import process from "node:process";
import { describe, expect, it } from "vitest";
import {
  createInMemoryReviewJournalForTests,
  openReviewJournal
} from "../server/review-journal.mjs";

const [major, minor] = process.versions.node.split(".").map(Number);
const supportsSqlite = major > 22 || (major === 22 && minor >= 13);
const id = "a".repeat(64);
const payload = Buffer.from('{"draft":true}');
function hashParts(...values) {
  const hash = createHash("sha256");
  for (const value of values) {
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value, "utf8");
    hash.update(String(bytes.length));
    hash.update(":");
    hash.update(bytes);
  }
  return hash.digest("hex");
}
function draft(overrides = {}) {
  return {
    submissionId: id,
    repository: "owner/repo",
    actorId: "actor-1",
    issueNumber: 42,
    mapId: "test-map",
    round: 1,
    submissionBytes: payload,
    closeRequested: true,
    contentDigest: hashParts(payload, "close"),
    ...overrides
  };
}

describe("review journal configuration", () => {
  it("rejects paths in the repository before creating any storage", async () => {
    await expect(openReviewJournal({ storageDir: process.cwd() })).rejects.toThrow(
      "outside the repository"
    );
    await expect(openReviewJournal({ storageDir: "relative" })).rejects.toThrow("absolute");
  });
});

describe.skipIf(!supportsSqlite)("review journal transactions", () => {
  it("atomically binds immutable draft bytes, actor, context and explicit close intent", async () => {
    const journal = await createInMemoryReviewJournalForTests();
    try {
      expect(await journal.saveDraft(draft())).toEqual({ status: "stored", storageId: id });
      expect(await journal.saveDraft(draft())).toEqual({ status: "existing", storageId: id });
      expect(await journal.saveDraft(draft({ actorId: "actor-2" }))).toEqual({
        status: "conflict"
      });
      expect(await journal.saveDraft(draft({ issueNumber: 99 }))).toEqual({ status: "conflict" });
      expect(
        await journal.saveDraft(
          draft({ closeRequested: false, contentDigest: hashParts(payload, "leave-open") })
        )
      ).toEqual({ status: "conflict" });
      await expect(journal.saveDraft(draft({ contentDigest: "b".repeat(64) }))).rejects.toThrow();
      expect(
        journal.readOwned(id, { repository: "owner/repo", actorId: "actor-2" })
      ).toBeUndefined();
      expect(
        journal.readOwned(id, { repository: "other/repo", actorId: "actor-1" })
      ).toBeUndefined();
      expect(
        journal.readOwned(id, { repository: "owner/repo", actorId: "actor-1" })?.submissionBytes
      ).toEqual(payload);
    } finally {
      journal.close();
    }
  });

  it("never retries an unfinished delivery or closes before confirmed delivery", async () => {
    const journal = await createInMemoryReviewJournalForTests();
    try {
      await journal.saveDraft(draft());
      expect(journal.claimClose(id)).toEqual({ status: "not_allowed" });
      expect(journal.claimDelivery(id)).toEqual({ status: "claimed" });
      expect(journal.claimDelivery(id)).toEqual({ status: "unknown" });
      expect(() =>
        journal.recordDelivered(id, { receipt: "r", chatRef: "s", reviewInputsReady: false })
      ).toThrow();
      expect(journal.claimClose(id)).toEqual({ status: "not_allowed" });
      expect(
        journal.recordDelivered(id, { receipt: "r", chatRef: "s", reviewInputsReady: true })
      ).toEqual({ status: "recorded" });
      expect(journal.claimDelivery(id)).toEqual({
        status: "delivered",
        receipt: "r",
        chatRef: "s"
      });
      expect(journal.claimClose(id)).toEqual({ status: "claimed" });
      expect(journal.claimClose(id)).toEqual({ status: "unknown" });
      expect(journal.recordClose(id, "unknown")).toEqual({ status: "recorded" });
      expect(journal.claimClose(id)).toEqual({ status: "unknown" });
    } finally {
      journal.close();
    }
  });

  it("never re-closes on replay and cannot close without explicit intent", async () => {
    const journal = await createInMemoryReviewJournalForTests();
    try {
      await journal.saveDraft(draft());
      expect(journal.claimDelivery(id)).toEqual({ status: "claimed" });
      journal.recordDelivered(id, { receipt: "r", chatRef: "s", reviewInputsReady: true });
      expect(journal.claimClose(id)).toEqual({ status: "claimed" });
      expect(journal.recordClose(id, "closed")).toEqual({ status: "recorded" });
      expect(journal.claimClose(id)).toEqual({ status: "previously_completed" });
      expect(journal.recordClose(id, "closed")).toEqual({ status: "conflict" });
      const other = "b".repeat(64);
      await journal.saveDraft(
        draft({
          submissionId: other,
          closeRequested: false,
          contentDigest: hashParts(payload, "leave-open")
        })
      );
      journal.claimDelivery(other);
      journal.recordDelivered(other, { receipt: "r", chatRef: "s", reviewInputsReady: true });
      expect(journal.claimClose(other)).toEqual({ status: "not_allowed" });
    } finally {
      journal.close();
    }
  });
});
