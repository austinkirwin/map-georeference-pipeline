import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
import { openPrivateSqlite } from "./private-sqlite.mjs";

const SHA = /^[a-f0-9]{64}$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const MAP = /^[a-z0-9][a-z0-9-]{1,80}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

function digest(values) {
  const hash = createHash("sha256");
  for (const value of values) {
    const text = String(value);
    hash.update(String(Buffer.byteLength(text)) + ":");
    hash.update(text);
  }
  return hash.digest("hex");
}

function fields(input) {
  if (
    !input ||
    typeof input.repository !== "string" ||
    !REPO.test(input.repository) ||
    input.repository.split("/").some((part) => part === "." || part === "..") ||
    typeof input.actorId !== "string" ||
    !input.actorId.trim() ||
    input.actorId.length > 256 ||
    typeof input.mapId !== "string" ||
    !MAP.test(input.mapId) ||
    !Number.isSafeInteger(input.issueNumber) ||
    input.issueNumber < 1 ||
    typeof input.idempotencyKey !== "string" ||
    !UUID.test(input.idempotencyKey) ||
    !Number.isSafeInteger(input.expiresAt) ||
    input.expiresAt < 1 ||
    typeof input.contentDigest !== "string" ||
    !SHA.test(input.contentDigest)
  )
    throw new Error("Invalid comment journal input.");
  return digest([
    input.repository.toLowerCase(),
    input.actorId,
    input.idempotencyKey.toLowerCase()
  ]);
}

/**
 * Durable atomic one-shot external-write journal; stores only digests and
 * routing identifiers. Claimed/unknown operations must never be blindly
 * retried. A host must verify the caller and use an encrypted private volume.
 */
export function createIssueCommentJournal(db) {
  if (!db || typeof db.exec !== "function" || typeof db.prepare !== "function")
    throw new Error("Private comment journal is required.");
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = DELETE;
    PRAGMA synchronous = EXTRA;
    CREATE TABLE IF NOT EXISTS issue_comments (
      operation_id TEXT PRIMARY KEY,
      binding_digest TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('in_progress', 'posted', 'unknown')),
      comment_id INTEGER
    );
  `);
  const insert = db.prepare(
    "INSERT OR IGNORE INTO issue_comments VALUES (?, ?, 'in_progress', NULL)"
  );
  const select = db.prepare("SELECT * FROM issue_comments WHERE operation_id = ?");
  const finish = db.prepare(
    "UPDATE issue_comments SET state = ?, comment_id = ? WHERE operation_id = ? AND binding_digest = ? AND state = 'in_progress'"
  );
  function binding(input) {
    return digest([
      input.repository.toLowerCase(),
      input.actorId,
      input.mapId,
      input.issueNumber,
      input.contentDigest,
      input.expiresAt
    ]);
  }
  return {
    claim(input) {
      const key = fields(input);
      const bound = binding(input);
      if (Number(insert.run(key, bound).changes) === 1) return { status: "claimed" };
      const prior = select.get(key);
      if (!prior || prior.binding_digest !== bound) return { status: "conflict" };
      if (
        prior.state === "posted" &&
        Number.isSafeInteger(prior.comment_id) &&
        prior.comment_id > 0
      )
        return { status: "posted", commentId: prior.comment_id };
      return { status: "unknown" };
    },
    record(input, outcome) {
      const key = fields(input);
      if (
        !outcome ||
        !["posted", "unknown"].includes(outcome.status) ||
        (outcome.status === "posted" &&
          (!Number.isSafeInteger(outcome.commentId) || outcome.commentId < 1))
      )
        throw new Error("Invalid comment result.");
      return Number(
        finish.run(
          outcome.status,
          outcome.status === "posted" ? outcome.commentId : null,
          key,
          binding(input)
        ).changes
      ) === 1
        ? { status: "recorded" }
        : { status: "conflict" };
    }
  };
}

/** Requires a private persistent volume; the resulting handle owns its DB. */
export async function openIssueCommentJournal({ storageDir }) {
  const db = await openPrivateSqlite({ storageDir, filename: "issue-comments.sqlite" });
  try {
    return { ...createIssueCommentJournal(db), close: () => db.close() };
  } catch (error) {
    db.close();
    throw error;
  }
}
