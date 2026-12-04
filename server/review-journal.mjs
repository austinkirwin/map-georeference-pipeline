import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { closeSync, constants, lstatSync, openSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const MODULE_REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SHA256 = /^[a-f0-9]{64}$/;
const MAX_DRAFT_BYTES = 1024 * 1024;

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

function outside(parent, target) {
  const path = relative(parent, target);
  return path === ".." || path.startsWith(".." + sep) || isAbsolute(path);
}

function requiredText(value, label, max = 512) {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new Error(`${label} is invalid.`);
  }
  return value;
}

function checkDirectoryChain(path, uid) {
  let current = resolve(path);
  for (;;) {
    const info = lstatSync(current);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error("Review journal directory and its parents must not be symbolic links.");
    }
    // Parents writable by other users may let them replace a checked directory.
    // Sticky, root/user-owned directories such as /tmp prevent such replacement.
    if (
      (info.uid !== uid && info.uid !== 0) ||
      ((info.mode & 0o022) !== 0 && (info.mode & 0o1000) === 0)
    ) {
      throw new Error("Review journal directory has an untrusted parent.");
    }
    const parent = dirname(current);
    if (parent === current) return;
    current = parent;
  }
}

function submissionId(value) {
  if (typeof value !== "string" || !SHA256.test(value)) throw new Error("Invalid submission ID.");
  return value;
}

/**
 * Open private durable storage only in an existing, owner-only POSIX directory
 * outside this repository. No production bypass of the permission check is
 * provided. Windows POSIX mode bits do not verify ACLs, so that platform
 * fails closed until a reviewed Windows ACL implementation is available.
 *
 * Requires Node >=22.13 with node:sqlite enabled and a persistent filesystem;
 * SQLite itself is experimental on some Node versions. Caller must configure
 * backups, encryption at rest and access control for the persistent volume.
 * Journal mutation and claim methods are server-internal primitives, not HTTP
 * handlers; callers must authenticate and authorize before invoking them.
 */
export async function openReviewJournal({ storageDir }) {
  if (typeof storageDir !== "string" || !isAbsolute(storageDir)) {
    throw new Error("A private absolute storage directory is required.");
  }
  const root = realpathSync(storageDir);
  const repoRoot = realpathSync(MODULE_REPOSITORY_ROOT);
  if (!outside(repoRoot, root))
    throw new Error("Review journal storage must be outside the repository.");
  if (process.platform === "win32" || typeof process.geteuid !== "function") {
    throw new Error("Review journal requires verified POSIX filesystem ownership and permissions.");
  }
  checkDirectoryChain(storageDir, process.geteuid());
  const rootInfo = statSync(root);
  if (
    !rootInfo.isDirectory() ||
    rootInfo.uid !== process.geteuid() ||
    (rootInfo.mode & 0o077) !== 0
  ) {
    throw new Error(
      "Review journal directory must be owned by this user and inaccessible to others."
    );
  }
  const databasePath = resolve(root, "review-journal.sqlite");
  try {
    const descriptor = openSync(
      databasePath,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0),
      0o600
    );
    closeSync(descriptor);
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
  }
  const databaseInfo = lstatSync(databasePath);
  if (
    !databaseInfo.isFile() ||
    databaseInfo.isSymbolicLink() ||
    databaseInfo.nlink !== 1 ||
    databaseInfo.uid !== process.geteuid() ||
    (databaseInfo.mode & 0o077) !== 0 ||
    dirname(realpathSync(databasePath)) !== root
  ) {
    throw new Error("Review journal file must be owner-only and inside the private directory.");
  }
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import("node:sqlite"));
  } catch {
    throw new Error("The review journal requires Node 22.13 or newer with node:sqlite enabled.");
  }
  const db = new DatabaseSync(databasePath);
  try {
    return createJournal(db);
  } catch (error) {
    db.close();
    throw error;
  }
}

/** In-memory only: deterministic unit tests must never be used for production storage. */
export async function createInMemoryReviewJournalForTests() {
  const { DatabaseSync } = await import("node:sqlite");
  return createJournal(new DatabaseSync(":memory:"));
}

function createJournal(db) {
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = DELETE;
    PRAGMA synchronous = EXTRA;
    CREATE TABLE IF NOT EXISTS drafts (
      submission_id TEXT PRIMARY KEY,
      repository TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      issue_number INTEGER NOT NULL,
      map_id TEXT NOT NULL,
      review_round INTEGER NOT NULL,
      content_digest TEXT NOT NULL,
      close_requested INTEGER NOT NULL CHECK(close_requested IN (0, 1)),
      submission_bytes BLOB NOT NULL,
      delivery_state TEXT NOT NULL DEFAULT 'new' CHECK(delivery_state IN ('new', 'in_progress', 'delivered')),
      delivery_receipt TEXT,
      chat_ref TEXT,
      close_state TEXT NOT NULL DEFAULT 'new' CHECK(close_state IN ('new', 'in_progress', 'closed', 'unknown'))
    );
  `);
  const insert = db.prepare(`INSERT OR IGNORE INTO drafts
    (submission_id, repository, actor_id, issue_number, map_id, review_round, content_digest, close_requested, submission_bytes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const select = db.prepare("SELECT * FROM drafts WHERE submission_id = ?");
  const deliveryClaim = db.prepare(
    "UPDATE drafts SET delivery_state = 'in_progress' WHERE submission_id = ? AND delivery_state = 'new'"
  );
  const deliveryComplete = db.prepare(
    "UPDATE drafts SET delivery_state = 'delivered', delivery_receipt = ?, chat_ref = ? WHERE submission_id = ? AND delivery_state = 'in_progress'"
  );
  const closeClaim = db.prepare(
    "UPDATE drafts SET close_state = 'in_progress' WHERE submission_id = ? AND close_state = 'new' AND close_requested = 1 AND delivery_state = 'delivered'"
  );
  const closeComplete = db.prepare(
    "UPDATE drafts SET close_state = ? WHERE submission_id = ? AND close_state = 'in_progress'"
  );

  function get(id) {
    return select.get(submissionId(id));
  }

  return {
    /** Compatible with the service's saveDraft adapter. */
    async saveDraft(value) {
      const id = submissionId(value.submissionId);
      const repository = requiredText(value.repository, "Repository", 201);
      const actorId = requiredText(value.actorId, "Actor", 256);
      const mapId = requiredText(value.mapId, "Map ID", 81);
      if (
        !Number.isSafeInteger(value.issueNumber) ||
        value.issueNumber < 1 ||
        !Number.isSafeInteger(value.round) ||
        value.round < 1 ||
        value.round > 9999 ||
        typeof value.closeRequested !== "boolean" ||
        !Buffer.isBuffer(value.submissionBytes) ||
        value.submissionBytes.length === 0 ||
        value.submissionBytes.length > MAX_DRAFT_BYTES ||
        typeof value.contentDigest !== "string" ||
        !SHA256.test(value.contentDigest) ||
        value.contentDigest !==
          hashParts(value.submissionBytes, value.closeRequested ? "close" : "leave-open")
      )
        throw new Error("Invalid draft data.");
      const outcome = insert.run(
        id,
        repository,
        actorId,
        value.issueNumber,
        mapId,
        value.round,
        value.contentDigest,
        value.closeRequested ? 1 : 0,
        value.submissionBytes
      );
      if (Number(outcome.changes) === 1) return { status: "stored", storageId: id };
      const prior = get(id);
      if (
        !prior ||
        prior.repository !== repository ||
        prior.actor_id !== actorId ||
        prior.issue_number !== value.issueNumber ||
        prior.map_id !== mapId ||
        prior.review_round !== value.round ||
        prior.content_digest !== value.contentDigest ||
        prior.close_requested !== Number(value.closeRequested) ||
        !Buffer.from(prior.submission_bytes).equals(value.submissionBytes)
      )
        return { status: "conflict" };
      return { status: "existing", storageId: id };
    },

    /** Atomically claim one delivery attempt; a prior unfinished attempt is ambiguous. */
    claimDelivery(id) {
      const key = submissionId(id);
      if (Number(deliveryClaim.run(key).changes) === 1) return { status: "claimed" };
      const draft = get(key);
      if (!draft) return { status: "missing" };
      if (draft.delivery_state === "delivered") {
        return { status: "delivered", receipt: draft.delivery_receipt, chatRef: draft.chat_ref };
      }
      return { status: "unknown" };
    },

    recordDelivered(id, { receipt, chatRef, reviewInputsReady }) {
      const key = submissionId(id);
      requiredText(receipt, "Delivery receipt");
      requiredText(chatRef, "Chat reference");
      if (reviewInputsReady !== true) throw new Error("Review inputs are not confirmed.");
      if (Number(deliveryComplete.run(receipt, chatRef, key).changes) === 1)
        return { status: "recorded" };
      const draft = get(key);
      if (
        draft?.delivery_state === "delivered" &&
        draft.delivery_receipt === receipt &&
        draft.chat_ref === chatRef
      )
        return { status: "recorded" };
      return { status: "conflict" };
    },

    /** A replay or ambiguous prior attempt must not start another Issue close. */
    claimClose(id) {
      const key = submissionId(id);
      if (Number(closeClaim.run(key).changes) === 1) return { status: "claimed" };
      const draft = get(key);
      if (!draft) return { status: "missing" };
      if (draft.close_state === "closed") return { status: "previously_completed" };
      if (draft.close_state === "in_progress" || draft.close_state === "unknown")
        return { status: "unknown" };
      return { status: "not_allowed" };
    },

    recordClose(id, outcome) {
      const key = submissionId(id);
      if (!["closed", "unknown"].includes(outcome)) throw new Error("Invalid close outcome.");
      if (Number(closeComplete.run(outcome, key).changes) === 1) return { status: "recorded" };
      return { status: "conflict" };
    },

    /** Data is visible only to the same actor in the same repository. */
    readOwned(id, { repository, actorId }) {
      const draft = get(id);
      if (!draft || draft.repository !== repository || draft.actor_id !== actorId) return undefined;
      return {
        submissionBytes: Buffer.from(draft.submission_bytes),
        deliveryState: draft.delivery_state,
        closeState: draft.close_state,
        chatRef: draft.chat_ref
      };
    },

    close() {
      db.close();
    }
  };
}
