/* global Request, Response */
import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { createGitHubAuth } from "../server/github-auth.mjs";
import { createGitHubSessionStore } from "../server/github-session-store.mjs";

function makeStore() {
  const states = new Map();
  const sessions = new Map();
  return {
    states,
    sessions,
    async putOAuth(key, value) {
      states.set(key, value);
    },
    async consumeOAuth(key) {
      const value = states.get(key);
      states.delete(key);
      return value;
    },
    async putSession(key, value) {
      sessions.set(key, value);
    },
    async getSession(key) {
      return sessions.get(key);
    },
    async deleteSession(key) {
      sessions.delete(key);
    }
  };
}

function setup(store = makeStore()) {
  let time = 1000000;
  const fetchImplementation = vi.fn(async (url) => {
    if (url === "https://github.com/login/oauth/access_token")
      return Response.json({
        access_token: "ghu_secret",
        token_type: "bearer",
        expires_in: 3600,
        refresh_token: "discard_this"
      });
    if (url === "https://api.github.com/user") return Response.json({ id: 42, login: "user" });
    throw new Error("unexpected request");
  });
  const auth = createGitHubAuth({
    origin: "https://review.example",
    clientId: "client_id",
    clientSecret: "client_secret",
    store,
    fetchImplementation,
    now: () => time
  });
  return {
    auth,
    store,
    fetchImplementation,
    advance: (ms) => {
      time += ms;
    }
  };
}

async function start(auth, query = "") {
  const result = await auth.beginLogin(new Request(`https://review.example/auth/login${query}`));
  const target = new URL(result.headers.get("location"));
  const state = target.searchParams.get("state");
  const cookie = result.headers.get("set-cookie").split(";")[0];
  return { result, target, state, cookie };
}

async function finish(auth, flow) {
  return auth.finishLogin(
    new Request(`https://review.example/auth/callback?state=${flow.state}&code=valid_code`, {
      headers: { cookie: flow.cookie }
    })
  );
}

describe("GitHub App sign-in primitives", () => {
  it("retains review context through encrypted SQLite-backed sign-in", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      const store = createGitHubSessionStore({ db, key: Buffer.alloc(32, 7), now: () => 1000000 });
      const { auth } = setup(store);
      const flow = await start(auth, "?map=kentwood-map&issue=15");
      const row = db.prepare("SELECT ciphertext FROM github_oauth_pending").get();
      expect(Buffer.from(row.ciphertext).includes(Buffer.from("kentwood-map"))).toBe(false);
      const result = await finish(auth, flow);
      expect(result.status).toBe(303);
      expect(result.headers.get("location")).toBe(
        "https://review.example/?map=kentwood-map&issue=15"
      );
      expect(db.prepare("SELECT COUNT(*) AS total FROM github_oauth_pending").get().total).toBe(0);
      const session = db.prepare("SELECT ciphertext FROM github_review_sessions").get();
      expect(Buffer.from(session.ciphertext).includes(Buffer.from("ghu_secret"))).toBe(false);
    } finally {
      db.close();
    }
  });

  it("preserves only validated picker context and rejects open redirects", async () => {
    const { auth, store } = setup();
    const flow = await start(auth, `?map=kentwood-map&issue=15&revision=${"b".repeat(64)}`);
    const result = await finish(auth, flow);
    expect(result.headers.get("location")).toBe(
      `https://review.example/?map=kentwood-map&issue=15&revision=${"b".repeat(64)}`
    );
    for (const query of [
      "?returnTo=https%3A%2F%2Fevil.example",
      "?map=kentwood-map&issue=15&issue=16",
      "?map=%2F%2Fevil.example",
      "?issue=1",
      "?map=kentwood-map&revision=not-a-digest"
    ]) {
      const rejected = await auth.beginLogin(
        new Request(`https://review.example/auth/login${query}`)
      );
      expect(rejected.status).toBe(400);
    }
    const forged = await start(auth);
    const stateId = createHash("sha256").update(forged.state).digest("hex");
    store.states.get(stateId).returnPath = "//evil.example/";
    expect((await finish(auth, forged)).status).toBe(400);
  });

  it("uses single-use PKCE and exposes only opaque cookies and sanitized identity", async () => {
    const { auth, store, fetchImplementation } = setup();
    const flow = await start(auth);
    expect(flow.result.status).toBe(302);
    expect(flow.target.origin).toBe("https://github.com");
    expect(flow.target.searchParams.get("redirect_uri")).toBe(
      "https://review.example/auth/callback"
    );
    expect(flow.target.searchParams.get("code_challenge_method")).toBe("S256");
    const stored = store.states.get(createHash("sha256").update(flow.state).digest("hex"));
    expect(flow.target.searchParams.get("code_challenge")).toBe(
      createHash("sha256").update(stored.verifier).digest("base64url")
    );
    const result = await finish(auth, flow);
    expect(result.status).toBe(303);
    expect(result.headers.get("location")).toBe("https://review.example/");
    expect(JSON.stringify([...result.headers])).not.toContain("ghu_secret");
    const sessionCookie = result.headers
      .getSetCookie()
      .find((item) => item.startsWith("__Host-review_session="));
    expect(sessionCookie).toContain("HttpOnly; Secure; SameSite=Lax");
    const request = new Request("https://review.example/v1/session", {
      headers: { cookie: sessionCookie.split(";")[0] }
    });
    const session = await auth.authenticate(request);
    expect(session).toMatchObject({ actorId: "42" });
    expect(session).not.toHaveProperty("accessToken");
    expect(await auth.userTokenForRequest(request)).toBe("ghu_secret");
    expect(JSON.stringify([...store.sessions.values()])).not.toContain("discard_this");
    expect((await finish(auth, flow)).status).toBe(400);
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
  });

  it("rejects bad or expired state and duplicate cookies before contacting GitHub", async () => {
    const { auth, fetchImplementation, advance } = setup();
    const flow = await start(auth);
    const mismatch = await auth.finishLogin(
      new Request(`https://review.example/auth/callback?state=${flow.state}&code=ok`, {
        headers: { cookie: "__Host-review_oauth=" + "a".repeat(43) }
      })
    );
    expect(mismatch.status).toBe(400);
    const duplicate = await auth.finishLogin(
      new Request(`https://review.example/auth/callback?state=${flow.state}&code=ok`, {
        headers: { cookie: `${flow.cookie}; ${flow.cookie}` }
      })
    );
    expect(duplicate.status).toBe(400);
    advance(600001);
    expect((await finish(auth, flow)).status).toBe(400);
    expect(fetchImplementation).not.toHaveBeenCalled();
  });

  it("expires sessions and requires same-origin CSRF protection for logout", async () => {
    const { auth, advance } = setup();
    const result = await finish(auth, await start(auth));
    const sessionCookie = result.headers
      .getSetCookie()
      .find((item) => item.startsWith("__Host-review_session="))
      .split(";")[0];
    const request = new Request("https://review.example/v1/session", {
      headers: { cookie: sessionCookie }
    });
    const session = await auth.authenticate(request);
    const logout = (origin, token) =>
      new Request("https://review.example/auth/logout", {
        method: "POST",
        headers: { cookie: sessionCookie, origin, "x-csrf-token": token }
      });
    expect((await auth.logout(logout("https://attacker.example", session.csrfToken))).status).toBe(
      403
    );
    expect((await auth.logout(logout("https://review.example", "bad"))).status).toBe(403);
    expect((await auth.logout(logout("https://review.example", session.csrfToken))).status).toBe(
      204
    );
    expect(await auth.authenticate(request)).toBeUndefined();
    const second = await finish(auth, await start(auth));
    const secondCookie = second.headers
      .getSetCookie()
      .find((item) => item.startsWith("__Host-review_session="))
      .split(";")[0];
    advance(3600000);
    expect(
      await auth.authenticate(
        new Request("https://review.example/v1/session", { headers: { cookie: secondCookie } })
      )
    ).toBeUndefined();
  });

  it("fails closed without an HTTPS origin and durable storage adapter", () => {
    expect(() =>
      createGitHubAuth({
        origin: "http://review.example",
        clientId: "client",
        clientSecret: "secret",
        store: makeStore()
      })
    ).toThrow();
    expect(() =>
      createGitHubAuth({
        origin: "https://review.example",
        clientId: "client",
        clientSecret: "secret"
      })
    ).toThrow();
  });
});
