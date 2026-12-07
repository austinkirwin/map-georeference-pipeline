import { DatabaseSync } from "node:sqlite";
import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import { validateReviewRevision } from "../src/lib/reviewRevision.ts";
import { createRevisionStore } from "../server/revision-store.mjs";

const context = {
  repository: "owner/maps",
  actorId: "42",
  mapId: "sample-map",
  issueNumber: 10,
  submissionId: "a".repeat(64),
  round: 1
};
const imageSha256 = "b".repeat(64);
const source = {
  format: "map-georeference-review-submission",
  version: "1.0",
  status: "draft",
  mapId: context.mapId,
  issueNumber: context.issueNumber,
  round: context.round,
  createdAt: "2026-01-01T00:00:00Z",
  image: { kind: "repository-review-copy", sha256: imageSha256 },
  suggestionPins: [],
  pointData: {
    format: "map-georeference-point-data",
    status: "draft",
    suggestionPins: [],
    map: { id: context.mapId, widthPx: 100, heightPx: 100 },
    controlPoints: [
      { id: "one", role: "fit" },
      { id: "two", role: "check" }
    ]
  }
};
const candidate = {
  format: "map-georeference-ai-revision",
  version: "1.0",
  status: "draft",
  mapId: context.mapId,
  imageSha256,
  sourceSubmissionId: context.submissionId,
  round: context.round,
  points: [
    {
      id: "one",
      role: "fit",
      historicPixel: { x: 10, y: 20 },
      modernLocation: { longitude: -85, latitude: 42, crs: "EPSG:4326" }
    }
  ]
};

function setup({ submission = source, delivered = true } = {}) {
  const db = new DatabaseSync(":memory:");
  const journal = {
    async readOwned(id, who) {
      if (
        id !== context.submissionId ||
        who.repository !== context.repository ||
        who.actorId !== context.actorId
      )
        return;
      return {
        submissionBytes: Buffer.from(JSON.stringify(submission)),
        deliveryState: delivered ? "delivered" : "new"
      };
    }
  };
  return createRevisionStore({
    db,
    journal,
    validateRevision: validateReviewRevision,
    now: () => 1000
  });
}

describe("private revision store", () => {
  it("validates against immutable source provenance, preserves omissions, and is idempotent", async () => {
    const store = setup();
    const result = await store.draftIngest.saveDraft(context, candidate);
    expect(result.status).toBe("stored");
    expect(await store.draftIngest.saveDraft(context, candidate)).toEqual({
      status: "existing",
      revisionId: result.revisionId
    });
    const saved = JSON.parse(
      store.draftIngest.readDraft(context, result.revisionId).toString("utf8")
    );
    expect(saved.omittedPointIds).toEqual(["two"]);
    expect(saved.points[0].role).toBe("fit");
    expect(
      await store.draftIngest.saveDraft(context, { ...candidate, aiNote: "Different draft" })
    ).toEqual({ status: "conflict" });
    expect(
      store.draftIngest.readDraft({ ...context, actorId: "other" }, result.revisionId)
    ).toBeUndefined();
    store.close();
  });

  it("rejects altered provenance, changed roles, and an undelivered source", async () => {
    const store = setup();
    for (const invalid of [
      { ...candidate, imageSha256: "0".repeat(64) },
      { ...candidate, sourceSubmissionId: "0".repeat(64) },
      { ...candidate, points: [{ ...candidate.points[0], role: "check" }] }
    ])
      await expect(store.draftIngest.saveDraft(context, invalid)).rejects.toThrow();
    await expect(
      store.draftIngest.saveDraft({ ...context, mapId: "wrong-map" }, candidate)
    ).rejects.toThrow();
    const undelivered = setup({ delivered: false });
    await expect(undelivered.draftIngest.saveDraft(context, candidate)).rejects.toThrow(
      "unavailable"
    );
    store.close();
    undelivered.close();
  });

  it("normalizes an uppercase source checksum without accepting a different image", async () => {
    const uppercase = setup({
      submission: { ...source, image: { ...source.image, sha256: imageSha256.toUpperCase() } }
    });
    const { revisionId } = await uppercase.draftIngest.saveDraft(context, candidate);
    const saved = JSON.parse(uppercase.draftIngest.readDraft(context, revisionId).toString("utf8"));
    expect(saved.imageSha256).toBe(imageSha256);
    await expect(
      uppercase.draftIngest.saveDraft(context, { ...candidate, imageSha256: "c".repeat(64) })
    ).rejects.toThrow();
    uppercase.close();
  });

  it("requires explicit publication authorization and never claims a picker loader exists", async () => {
    const store = setup();
    const { revisionId } = await store.draftIngest.saveDraft(context, candidate);
    const operation = { ...context, revisionId };
    expect(store.publication.getPublishable(context)).toMatchObject({
      validated: true,
      publicationAuthorized: false,
      availableInPicker: false
    });
    expect(store.revisionJournal.claim(operation)).toEqual({ status: "not_allowed" });
    expect(store.publication.authorizePublication(context, revisionId, false)).toEqual({
      status: "not_allowed"
    });
    expect(store.publication.authorizePublication(context, undefined, true)).toEqual({
      status: "not_allowed"
    });
    expect(store.publication.authorizePublication(context, revisionId, true)).toEqual({
      status: "authorized"
    });
    expect(store.publication.getPublishable(context)).toMatchObject({
      publicationAuthorized: true,
      availableInPicker: false
    });
    expect(
      store.publication.authorizePublication({ ...context, actorId: "other" }, revisionId, true)
    ).toEqual({ status: "not_allowed" });
    store.close();
  });

  it("only binds a confirmed recorded Issue once; ambiguous creation cannot retry", async () => {
    const store = setup();
    const { revisionId } = await store.draftIngest.saveDraft(context, candidate);
    store.publication.authorizePublication(context, revisionId, true);
    const operation = { ...context, revisionId };
    expect(store.revisionJournal.claim(context)).toEqual({ status: "not_allowed" });
    expect(store.revisionJournal.record({ ...context, outcome: "unknown" })).toEqual({
      status: "not_allowed"
    });
    expect(store.publication.bindCreatedIssue({ ...context, issueNumberCreated: 11 })).toEqual({
      status: "not_allowed"
    });
    expect(store.publication.resolveIssueBinding(context)).toBeUndefined();
    expect(store.publication.bindCreatedIssue({ ...operation, issueNumberCreated: 11 })).toEqual({
      status: "not_allowed"
    });
    expect(store.revisionJournal.claim(operation)).toEqual({ status: "claimed" });
    expect(store.revisionJournal.claim(operation)).toEqual({ status: "unknown" });
    expect(
      store.revisionJournal.record({ ...operation, outcome: "created", issueNumberCreated: 11 })
    ).toEqual({ status: "recorded" });
    expect(store.publication.bindCreatedIssue({ ...operation, issueNumberCreated: 12 })).toEqual({
      status: "not_allowed"
    });
    expect(store.publication.bindCreatedIssue({ ...operation, issueNumberCreated: 11 })).toEqual({
      status: "bound"
    });
    expect(store.publication.bindCreatedIssue({ ...operation, issueNumberCreated: 11 })).toEqual({
      status: "bound"
    });
    expect(store.publication.resolveIssueBinding(operation)).toEqual({
      repository: context.repository,
      mapId: context.mapId,
      revisionId,
      submissionId: context.submissionId,
      issueNumber: 11
    });
    expect(store.revisionJournal.claim(operation)).toEqual({ status: "unknown" });
    store.close();

    const uncertain = setup();
    const saved = await uncertain.draftIngest.saveDraft(context, candidate);
    uncertain.publication.authorizePublication(context, saved.revisionId, true);
    const second = { ...context, revisionId: saved.revisionId };
    expect(uncertain.revisionJournal.claim(second)).toEqual({ status: "claimed" });
    expect(uncertain.revisionJournal.record({ ...second, outcome: "unknown" })).toEqual({
      status: "recorded"
    });
    expect(uncertain.revisionJournal.claim(second)).toEqual({ status: "unknown" });
    expect(uncertain.publication.bindCreatedIssue({ ...second, issueNumberCreated: 11 })).toEqual({
      status: "not_allowed"
    });
    uncertain.close();
  });
});
