import { Buffer } from "node:buffer";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { createGitHubSessionStore } from "../server/github-session-store.mjs";

function fixture(options = {}) {
  const db = new DatabaseSync(":memory:");
  let time = 1000000;
  const key = Buffer.alloc(32, 7);
  const store = createGitHubSessionStore({ db, key, now: () => time, ...options });
  return { db, key, store, advance: (ms) => (time += ms) };
}

const oauthId = "a".repeat(64);
const sessionId = "b".repeat(64);
const oauth = {
  verifier: "v".repeat(43),
  returnPath: "/?map=kentwood-map&issue=15",
  expiresAt: 1000010
};
const session = {
  actorId: "42",
  csrfToken: "c".repeat(43),
  accessToken: "ghu_secret_token",
  expiresAt: 1000050
};

describe("encrypted GitHub session storage", () => {
  it("encrypts secrets and atomically consumes OAuth state once", async () => {
    const { db, store } = fixture();
    try {
      await store.putOAuth(oauthId, oauth);
      const row = db.prepare("SELECT * FROM github_oauth_pending WHERE record_id = ?").get(oauthId);
      expect(Buffer.from(row.ciphertext).includes(Buffer.from(oauth.verifier))).toBe(false);
      const claims = await Promise.all([store.consumeOAuth(oauthId), store.consumeOAuth(oauthId)]);
      expect(claims.filter(Boolean)).toEqual([oauth]);
      expect(await store.consumeOAuth(oauthId)).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it("encrypts session tokens and honors expiration and revocation", async () => {
    const { db, store, advance } = fixture();
    try {
      await store.putSession(sessionId, session);
      const row = db
        .prepare("SELECT * FROM github_review_sessions WHERE record_id = ?")
        .get(sessionId);
      const bytes = Buffer.from(row.ciphertext);
      expect(bytes.includes(Buffer.from(session.accessToken))).toBe(false);
      expect(bytes.includes(Buffer.from(session.csrfToken))).toBe(false);
      expect(await store.getSession(sessionId)).toEqual(session);
      advance(50);
      expect(await store.getSession(sessionId)).toBeUndefined();
      expect(db.prepare("SELECT COUNT(*) AS total FROM github_review_sessions").get().total).toBe(
        0
      );
      await store.putSession(sessionId, { ...session, expiresAt: 1000100 });
      await store.deleteSession(sessionId);
      expect(await store.getSession(sessionId)).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it("fails closed on tampering, key mismatch, or moving ciphertext to another record", async () => {
    const { db, store, key } = fixture();
    try {
      await store.putSession(sessionId, session);
      const wrongKey = createGitHubSessionStore({
        db,
        key: Buffer.alloc(32, 8),
        now: () => 1000000
      });
      expect(await wrongKey.getSession(sessionId)).toBeUndefined();
      const row = db
        .prepare("SELECT * FROM github_review_sessions WHERE record_id = ?")
        .get(sessionId);
      const newId = "c".repeat(64);
      db.prepare("INSERT INTO github_review_sessions VALUES (?, ?, ?)").run(
        newId,
        row.expires_at,
        row.ciphertext
      );
      expect(await store.getSession(newId)).toBeUndefined();
      const changed = Buffer.from(row.ciphertext);
      changed[changed.length - 1] ^= 1;
      db.prepare("UPDATE github_review_sessions SET ciphertext = ? WHERE record_id = ?").run(
        changed,
        sessionId
      );
      expect(await store.getSession(sessionId)).toBeUndefined();
      expect(key.length).toBe(32);
    } finally {
      db.close();
    }
  });

  it("rejects malformed IDs and overly long or expired lifetimes", async () => {
    const { db, store } = fixture();
    try {
      await expect(store.putOAuth("bad", oauth)).rejects.toThrow();
      await expect(store.putOAuth(oauthId, { ...oauth, expiresAt: 1600001 })).rejects.toThrow();
      await expect(store.putOAuth(oauthId, { ...oauth, expiresAt: 1000000 })).rejects.toThrow();
      await expect(
        store.putSession(sessionId, { ...session, expiresAt: 29800001 })
      ).rejects.toThrow();
      await expect(
        store.putSession(sessionId, { ...session, accessToken: "secret\r\n" })
      ).rejects.toThrow();
      await store.putOAuth(oauthId, oauth);
      await expect(store.putOAuth(oauthId, oauth)).rejects.toThrow();
    } finally {
      db.close();
    }
  });

  it("caps pending and session records without overwriting existing records", async () => {
    const { db, key, store } = fixture({ maxPending: 1, maxSessions: 1 });
    const secondStore = createGitHubSessionStore({
      db,
      key,
      now: () => 1000000,
      maxPending: 1,
      maxSessions: 1
    });
    try {
      const oauthAttempts = await Promise.allSettled([
        store.putOAuth(oauthId, oauth),
        secondStore.putOAuth("c".repeat(64), oauth)
      ]);
      expect(oauthAttempts.map((attempt) => attempt.status)).toEqual(["fulfilled", "rejected"]);
      expect(await store.consumeOAuth(oauthId)).toEqual(oauth);

      const sessionAttempts = await Promise.allSettled([
        store.putSession(sessionId, session),
        secondStore.putSession("d".repeat(64), session)
      ]);
      expect(sessionAttempts.map((attempt) => attempt.status)).toEqual(["fulfilled", "rejected"]);
      expect(await store.getSession(sessionId)).toEqual(session);
    } finally {
      db.close();
    }
  });

  it("cleans expired OAuth and session records during insertion", async () => {
    const { db, store, advance } = fixture({ maxPending: 1, maxSessions: 1 });
    try {
      await store.putOAuth(oauthId, oauth);
      await store.putSession(sessionId, session);
      advance(10);
      await store.putOAuth("c".repeat(64), { ...oauth, expiresAt: 1000100 });
      expect(db.prepare("SELECT COUNT(*) AS total FROM github_oauth_pending").get().total).toBe(1);
      expect(await store.consumeOAuth(oauthId)).toBeUndefined();
      advance(40);
      await expect(
        store.putOAuth("d".repeat(64), { ...oauth, expiresAt: 1000100 })
      ).rejects.toThrow("storage is full");
      expect(db.prepare("SELECT COUNT(*) AS total FROM github_review_sessions").get().total).toBe(
        0
      );
      await store.putSession("e".repeat(64), { ...session, expiresAt: 1000100 });
    } finally {
      db.close();
    }
  });

  it("requires an injected database and a 32-byte binary key", () => {
    const db = new DatabaseSync(":memory:");
    try {
      expect(() => createGitHubSessionStore({ db, key: Buffer.alloc(31) })).toThrow();
      expect(() => createGitHubSessionStore({ db, key: "a".repeat(32) })).toThrow();
      expect(() => createGitHubSessionStore({ key: Buffer.alloc(32) })).toThrow();
      expect(() =>
        createGitHubSessionStore({ db, key: Buffer.alloc(32), maxPending: 2049 })
      ).toThrow();
      expect(() =>
        createGitHubSessionStore({ db, key: Buffer.alloc(32), maxSessions: 4097 })
      ).toThrow();
      expect(() =>
        createGitHubSessionStore({ db, key: Buffer.alloc(32), maxSessions: 0 })
      ).toThrow();
    } finally {
      db.close();
    }
  });
});
