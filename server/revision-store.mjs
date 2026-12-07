import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { validateReviewSubmission } from "../scripts/dropbox-review-submit.mjs";
import { openPrivateSqlite } from "./private-sqlite.mjs";

const DIGEST = /^[a-f0-9]{64}$/;
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const MAP_ID = /^[a-z0-9][a-z0-9-]{1,80}$/;
const MAX_REVISION_BYTES = 1024 * 1024;

function validContext(c) {
  return (
    c &&
    typeof c === "object" &&
    typeof c.repository === "string" &&
    REPOSITORY.test(c.repository) &&
    c.repository.split("/").every((p) => p !== "." && p !== "..") &&
    typeof c.actorId === "string" &&
    c.actorId.trim().length > 0 &&
    c.actorId.length <= 256 &&
    typeof c.mapId === "string" &&
    MAP_ID.test(c.mapId) &&
    typeof c.submissionId === "string" &&
    DIGEST.test(c.submissionId) &&
    Number.isSafeInteger(c.issueNumber) &&
    c.issueNumber > 0 &&
    Number.isSafeInteger(c.round) &&
    c.round > 0 &&
    c.round < 9999
  );
}

/**
 * Private server primitives only; no route, picker loader or authorization is
 * provided. The caller must authenticate, authorize the actor for the Issue,
 * and supply an independently reviewed validateRevision implementation.
 * Only a privileged human-facing handler may receive publication/journal
 * methods; never expose them to the model-analysis process.
 *
 * This database contains draft map coordinates and review notes. The operator
 * must provide encrypted persistent storage, backups, and access controls.
 * The injected review journal must bind its source data to the same actor and
 * repository and report delivered only after the source image is verified.
 */
export function createRevisionStore({ db, journal, validateRevision, now = Date.now }) {
  if (
    !db ||
    typeof db.exec !== "function" ||
    typeof db.prepare !== "function" ||
    !journal ||
    typeof journal.readOwned !== "function" ||
    typeof validateRevision !== "function" ||
    typeof now !== "function"
  ) {
    throw new Error("Revision storage is not configured.");
  }
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = DELETE;
    PRAGMA synchronous = EXTRA;
    CREATE TABLE IF NOT EXISTS revisions (
      revision_id TEXT PRIMARY KEY,
      submission_id TEXT NOT NULL UNIQUE,
      repository TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      map_id TEXT NOT NULL,
      issue_number INTEGER NOT NULL,
      review_round INTEGER NOT NULL,
      image_sha256 TEXT NOT NULL,
      revision_bytes BLOB NOT NULL,
      authorized_by TEXT,
      authorized_at INTEGER,
      issue_state TEXT NOT NULL DEFAULT 'new' CHECK(issue_state IN ('new','in_progress','created','unknown')),
      created_issue INTEGER,
      bound_issue INTEGER,
      UNIQUE(repository, bound_issue)
    );
  `);
  const bySubmission = db.prepare("SELECT * FROM revisions WHERE submission_id = ?");
  const insert = db.prepare(`INSERT OR IGNORE INTO revisions
    (revision_id, submission_id, repository, actor_id, map_id, issue_number, review_round, image_sha256, revision_bytes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const authorize = db.prepare(`UPDATE revisions SET authorized_by = ?, authorized_at = ?
    WHERE revision_id = ? AND authorized_by IS NULL AND issue_state = 'new'`);
  const claim = db.prepare(`UPDATE revisions SET issue_state = 'in_progress'
    WHERE revision_id = ? AND authorized_by IS NOT NULL AND issue_state = 'new'`);
  const record = db.prepare(`UPDATE revisions SET issue_state = ?, created_issue = ?
    WHERE revision_id = ? AND issue_state = 'in_progress'`);
  const bind = db.prepare(`UPDATE revisions SET bound_issue = ?
    WHERE revision_id = ? AND issue_state = 'created' AND created_issue = ? AND bound_issue IS NULL`);

  function rowFor(context, revisionId) {
    if (!validContext(context) || (revisionId !== undefined && !DIGEST.test(revisionId))) return;
    const row = bySubmission.get(context.submissionId);
    if (
      !row ||
      row.repository !== context.repository ||
      row.actor_id !== context.actorId ||
      row.map_id !== context.mapId ||
      row.issue_number !== context.issueNumber ||
      row.review_round !== context.round ||
      (revisionId && row.revision_id !== revisionId)
    )
      return;
    return row;
  }

  async function saveDraft(context, candidate) {
    if (!validContext(context)) throw new Error("Invalid revision context.");
    const stored = await journal.readOwned(context.submissionId, {
      repository: context.repository,
      actorId: context.actorId
    });
    if (!stored || stored.deliveryState !== "delivered")
      throw new Error("Source submission unavailable.");
    const bytes = Buffer.from(stored.submissionBytes);
    const metadata = validateReviewSubmission(bytes);
    const source = JSON.parse(bytes.toString("utf8"));
    if (
      metadata.mapId !== context.mapId ||
      metadata.issueNumber !== context.issueNumber ||
      metadata.round !== context.round ||
      typeof source.image.sha256 !== "string" ||
      !DIGEST.test(source.image.sha256.toLowerCase())
    )
      throw new Error("Source provenance does not match.");
    const imageSha256 = source.image.sha256.toLowerCase();
    const validationContext = {
      mapId: context.mapId,
      imageSha256,
      sourceSubmissionId: context.submissionId,
      round: context.round,
      widthPx: source.pointData.map.widthPx,
      heightPx: source.pointData.map.heightPx,
      sourcePoints: source.pointData.controlPoints.map(({ id, role }) => ({ id, role }))
    };
    const validated = validateRevision(candidate, validationContext);
    if (
      !validated ||
      validated.format !== "map-georeference-ai-revision" ||
      validated.status !== "draft" ||
      validated.mapId !== context.mapId ||
      validated.sourceSubmissionId !== context.submissionId ||
      validated.imageSha256 !== imageSha256 ||
      validated.round !== context.round ||
      !Array.isArray(validated.points) ||
      !Array.isArray(validated.omittedPointIds)
    ) {
      throw new Error("Revision validator returned invalid data.");
    }
    const revisionBytes = Buffer.from(JSON.stringify(validated), "utf8");
    if (!revisionBytes.length || revisionBytes.length > MAX_REVISION_BYTES)
      throw new Error("Revision is too large.");
    const revisionId = createHash("sha256").update(revisionBytes).digest("hex");
    const inserted = insert.run(
      revisionId,
      context.submissionId,
      context.repository,
      context.actorId,
      context.mapId,
      context.issueNumber,
      context.round,
      imageSha256,
      revisionBytes
    );
    if (Number(inserted.changes) === 1) return { status: "stored", revisionId };
    const existing = rowFor(context, revisionId);
    if (existing && Buffer.from(existing.revision_bytes).equals(revisionBytes))
      return { status: "existing", revisionId };
    return { status: "conflict" };
  }

  function authorizePublication(context, revisionId, confirmed) {
    if (typeof revisionId !== "string" || !DIGEST.test(revisionId))
      return { status: "not_allowed" };
    const row = rowFor(context, revisionId);
    if (!row || confirmed !== true) return { status: "not_allowed" };
    const timestamp = now();
    if (!Number.isSafeInteger(timestamp) || timestamp < 1)
      throw new Error("Invalid authorization time.");
    if (Number(authorize.run(context.actorId, timestamp, revisionId).changes) === 1)
      return { status: "authorized" };
    if (row.authorized_by === context.actorId) return { status: "authorized" };
    return { status: "conflict" };
  }

  function getPublishable(context) {
    const row = rowFor(context);
    if (!row) return undefined;
    return {
      revisionId: row.revision_id,
      validated: true,
      publicationAuthorized: row.authorized_by === context.actorId,
      // No trusted picker loader is implemented. Never attest availability here.
      availableInPicker: false
    };
  }

  function claimIssue(context) {
    if (!context || typeof context.revisionId !== "string" || !DIGEST.test(context.revisionId))
      return { status: "not_allowed" };
    const row = rowFor(context, context.revisionId);
    if (!row || !row.authorized_by) return { status: "not_allowed" };
    return Number(claim.run(row.revision_id).changes) === 1
      ? { status: "claimed" }
      : { status: "unknown" };
  }

  function recordIssue(context) {
    if (!context || typeof context.revisionId !== "string" || !DIGEST.test(context.revisionId))
      return { status: "not_allowed" };
    const row = rowFor(context, context.revisionId);
    if (
      !row ||
      !["created", "unknown"].includes(context.outcome) ||
      (context.outcome === "created" &&
        (!Number.isSafeInteger(context.issueNumberCreated) || context.issueNumberCreated < 1)) ||
      (context.outcome === "unknown" && context.issueNumberCreated !== undefined)
    )
      return { status: "not_allowed" };
    const issue = context.outcome === "created" ? context.issueNumberCreated : null;
    return Number(record.run(context.outcome, issue, row.revision_id).changes) === 1
      ? { status: "recorded" }
      : { status: "conflict" };
  }

  function bindCreatedIssue(context) {
    if (!context || typeof context.revisionId !== "string" || !DIGEST.test(context.revisionId))
      return { status: "not_allowed" };
    const row = rowFor(context, context.revisionId);
    if (
      !row ||
      row.issue_state !== "created" ||
      !Number.isSafeInteger(context.issueNumberCreated) ||
      row.created_issue !== context.issueNumberCreated
    )
      return { status: "not_allowed" };
    if (row.bound_issue === context.issueNumberCreated) return { status: "bound" };
    if (row.bound_issue !== null) return { status: "conflict" };
    try {
      return Number(
        bind.run(context.issueNumberCreated, row.revision_id, context.issueNumberCreated).changes
      ) === 1
        ? { status: "bound" }
        : { status: "conflict" };
    } catch {
      return { status: "conflict" };
    }
  }

  function resolveIssueBinding(context) {
    if (!context || typeof context.revisionId !== "string" || !DIGEST.test(context.revisionId))
      return;
    const row = rowFor(context, context.revisionId);
    if (
      !row ||
      row.issue_state !== "created" ||
      row.bound_issue !== row.created_issue ||
      !row.bound_issue
    )
      return;
    return {
      repository: row.repository,
      mapId: row.map_id,
      revisionId: row.revision_id,
      submissionId: row.submission_id,
      issueNumber: row.bound_issue
    };
  }

  return {
    draftIngest: {
      saveDraft,
      readDraft(context, revisionId) {
        if (typeof revisionId !== "string" || !DIGEST.test(revisionId)) return;
        const row = rowFor(context, revisionId);
        if (row) return Buffer.from(row.revision_bytes);
      }
    },
    publication: { authorizePublication, getPublishable, bindCreatedIssue, resolveIssueBinding },
    revisionJournal: { claim: claimIssue, record: recordIssue },
    close() {
      db.close();
    }
  };
}

/** Production use additionally requires a reviewed durable private volume. */
export async function openRevisionStore({ storageDir, journal, validateRevision, now }) {
  const db = await openPrivateSqlite({ storageDir, filename: "review-revisions.sqlite" });
  try {
    return createRevisionStore({ db, journal, validateRevision, now });
  } catch (error) {
    db.close();
    throw error;
  }
}
