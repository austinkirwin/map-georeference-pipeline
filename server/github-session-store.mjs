import { Buffer } from "node:buffer";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { openPrivateSqlite } from "./private-sqlite.mjs";

const ID = /^[a-f0-9]{64}$/;
const OPAQUE = /^[A-Za-z0-9_-]{43}$/;
const ACCESS_TOKEN = /^[A-Za-z0-9_-]{1,512}$/;
const ACTOR = /^[1-9][0-9]{0,19}$/;
const OAUTH_TTL = 10 * 60 * 1000;
const SESSION_TTL = 8 * 60 * 60 * 1000;
const MAX_CIPHERTEXT_BYTES = 8192;
const ENVELOPE_VERSION = 1;
const MAX_PENDING_RECORDS = 2048;
const MAX_SESSION_RECORDS = 4096;

function validId(id) {
  if (typeof id !== "string" || !ID.test(id)) throw new Error("Invalid authentication record ID.");
}

function safeTime(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function validOAuth(value) {
  return (
    value &&
    typeof value === "object" &&
    typeof value.verifier === "string" &&
    OPAQUE.test(value.verifier) &&
    (value.returnPath === undefined ||
      (typeof value.returnPath === "string" && value.returnPath.length <= 256)) &&
    safeTime(value.expiresAt)
  );
}

function validSession(value) {
  return (
    value &&
    typeof value === "object" &&
    typeof value.actorId === "string" &&
    ACTOR.test(value.actorId) &&
    typeof value.csrfToken === "string" &&
    OPAQUE.test(value.csrfToken) &&
    typeof value.accessToken === "string" &&
    ACCESS_TOKEN.test(value.accessToken) &&
    safeTime(value.expiresAt)
  );
}

/**
 * Store encrypted server-only OAuth and session records in an injected SQLite
 * DatabaseSync. The caller MUST open the database in a verified private,
 * durable directory outside the repository, provide backups and manage a
 * randomly generated 32-byte key in its secret manager. Reusing a database
 * with a different key invalidates all existing sign-ins. This module does not
 * authenticate users or expose credentials over HTTP. The separate opener
 * below verifies the path before opening the private database.
 * Inserts prune expired records and apply atomic record caps. Operators still
 * need admission control and rate limiting; caps alone do not stop denial of
 * service against sign-in. A caller may only lower, never raise, those caps.
 */
export function createGitHubSessionStore({
  db,
  key,
  now = Date.now,
  maxPending = MAX_PENDING_RECORDS,
  maxSessions = MAX_SESSION_RECORDS
}) {
  if (
    !db ||
    typeof db.exec !== "function" ||
    typeof db.prepare !== "function" ||
    !Buffer.isBuffer(key) ||
    key.length !== 32 ||
    typeof now !== "function" ||
    !Number.isSafeInteger(maxPending) ||
    maxPending < 1 ||
    maxPending > MAX_PENDING_RECORDS ||
    !Number.isSafeInteger(maxSessions) ||
    maxSessions < 1 ||
    maxSessions > MAX_SESSION_RECORDS
  ) {
    throw new Error("Private session storage and a 32-byte key are required.");
  }
  const encryptionKey = Buffer.from(key);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = DELETE;
    PRAGMA synchronous = EXTRA;
    CREATE TABLE IF NOT EXISTS github_oauth_pending (
      record_id TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL,
      ciphertext BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS github_review_sessions (
      record_id TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL,
      ciphertext BLOB NOT NULL
    );
    CREATE INDEX IF NOT EXISTS github_oauth_expiry ON github_oauth_pending(expires_at);
    CREATE INDEX IF NOT EXISTS github_sessions_expiry ON github_review_sessions(expires_at);
  `);
  const insertOAuth = db.prepare(
    "INSERT INTO github_oauth_pending (record_id, expires_at, ciphertext) SELECT ?, ?, ? WHERE (SELECT COUNT(*) FROM github_oauth_pending) < ?"
  );
  const consumeOAuth = db.prepare(
    "DELETE FROM github_oauth_pending WHERE record_id = ? RETURNING expires_at, ciphertext"
  );
  const insertSession = db.prepare(
    "INSERT INTO github_review_sessions (record_id, expires_at, ciphertext) SELECT ?, ?, ? WHERE (SELECT COUNT(*) FROM github_review_sessions) < ?"
  );
  const selectSession = db.prepare(
    "SELECT expires_at, ciphertext FROM github_review_sessions WHERE record_id = ?"
  );
  const deleteSession = db.prepare("DELETE FROM github_review_sessions WHERE record_id = ?");
  const expireOAuth = db.prepare("DELETE FROM github_oauth_pending WHERE expires_at <= ?");
  const expireSessions = db.prepare("DELETE FROM github_review_sessions WHERE expires_at <= ?");

  function timestamp() {
    const value = now();
    if (!safeTime(value)) throw new Error("Authentication clock unavailable.");
    return value;
  }

  function pruneExpired(at) {
    expireOAuth.run(at);
    expireSessions.run(at);
  }

  function associatedData(kind, id, expiresAt) {
    return Buffer.from(`github-review-auth-v1:${kind}:${id}:${expiresAt}`, "utf8");
  }

  function encrypt(kind, id, value) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", encryptionKey, iv);
    cipher.setAAD(associatedData(kind, id, value.expiresAt));
    const ciphertext = Buffer.concat([
      cipher.update(JSON.stringify(value), "utf8"),
      cipher.final()
    ]);
    return Buffer.concat([Buffer.from([ENVELOPE_VERSION]), iv, cipher.getAuthTag(), ciphertext]);
  }

  function decrypt(kind, id, row, validate) {
    if (!row || !safeTime(row.expires_at)) return undefined;
    const at = timestamp();
    if (row.expires_at <= at) return undefined;
    if (!(row.ciphertext instanceof Uint8Array)) return undefined;
    const payload = Buffer.from(row.ciphertext);
    if (
      payload.length < 30 ||
      payload.length > MAX_CIPHERTEXT_BYTES ||
      payload[0] !== ENVELOPE_VERSION
    ) {
      return undefined;
    }
    try {
      const decipher = createDecipheriv("aes-256-gcm", encryptionKey, payload.subarray(1, 13));
      decipher.setAAD(associatedData(kind, id, row.expires_at));
      decipher.setAuthTag(payload.subarray(13, 29));
      const plaintext = Buffer.concat([decipher.update(payload.subarray(29)), decipher.final()]);
      const value = JSON.parse(plaintext.toString("utf8"));
      return validate(value) && value.expiresAt === row.expires_at ? value : undefined;
    } catch {
      // Bad ciphertext, wrong key, and invalid JSON are all unauthenticated.
      return undefined;
    }
  }

  return {
    async putOAuth(id, value) {
      validId(id);
      const at = timestamp();
      if (!validOAuth(value) || value.expiresAt <= at || value.expiresAt > at + OAUTH_TTL) {
        throw new Error("Invalid OAuth record.");
      }
      const data = {
        verifier: value.verifier,
        ...(value.returnPath === undefined ? {} : { returnPath: value.returnPath }),
        expiresAt: value.expiresAt
      };
      pruneExpired(at);
      // The count predicate and insertion run as one SQLite write statement;
      // separate connections cannot both claim the same remaining slot.
      const result = insertOAuth.run(id, data.expiresAt, encrypt("oauth", id, data), maxPending);
      if (result.changes !== 1) throw new Error("Authentication storage is full.");
    },

    async consumeOAuth(id) {
      validId(id);
      // A single SQLite statement claims and deletes the state before any
      // validation or network request, so it cannot be replayed concurrently.
      const row = consumeOAuth.get(id);
      return decrypt("oauth", id, row, validOAuth);
    },

    async putSession(id, value) {
      validId(id);
      const at = timestamp();
      if (!validSession(value) || value.expiresAt <= at || value.expiresAt > at + SESSION_TTL) {
        throw new Error("Invalid session record.");
      }
      const data = {
        actorId: value.actorId,
        csrfToken: value.csrfToken,
        accessToken: value.accessToken,
        expiresAt: value.expiresAt
      };
      pruneExpired(at);
      const result = insertSession.run(
        id,
        data.expiresAt,
        encrypt("session", id, data),
        maxSessions
      );
      if (result.changes !== 1) throw new Error("Authentication storage is full.");
    },

    async getSession(id) {
      validId(id);
      const row = selectSession.get(id);
      const result = decrypt("session", id, row, validSession);
      if (!result && row && safeTime(row.expires_at) && row.expires_at <= timestamp()) {
        deleteSession.run(id);
      }
      return result;
    },

    async deleteSession(id) {
      validId(id);
      deleteSession.run(id);
    },

    async purgeExpired() {
      pruneExpired(timestamp());
    }
  };
}

/**
 * Open the fixed-name session database in a private persistent POSIX volume.
 * Key provisioning, rotation, backups, and encrypted-volume policy remain the
 * operator's responsibility. This fails closed on Windows, where mode bits do
 * not establish the required ACLs. No in-memory fallback is used.
 */
export async function openGitHubSessionStore({ storageDir, key, now = Date.now }) {
  if (!Buffer.isBuffer(key) || key.length !== 32 || typeof now !== "function") {
    throw new Error("A 32-byte session encryption key is required.");
  }
  const db = await openPrivateSqlite({ storageDir, filename: "github-review-sessions.sqlite" });
  try {
    const store = createGitHubSessionStore({ db, key, now });
    return { ...store, close: () => db.close() };
  } catch (error) {
    db.close();
    throw error;
  }
}
