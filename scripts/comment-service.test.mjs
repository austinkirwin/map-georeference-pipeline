/* global Request, Response */
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { createCommentService, createConfiguredIssueResolver } from "../server/comment-service.mjs";
import { createIssueCommentJournal } from "../server/issue-comment-journal.mjs";

function sessionStore() {
  const pending = new Map();
  const sessions = new Map();
  return {
    async putOAuth(key, value) {
      pending.set(key, value);
    },
    async consumeOAuth(key) {
      const value = pending.get(key);
      pending.delete(key);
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

describe("hosted comment service composition", () => {
  it("only resolves operator-configured map and Issue bindings", async () => {
    const bindings = { 2: "kentwood-map" };
    const resolve = createConfiguredIssueResolver("owner/maps", bindings);
    bindings["2"] = "changed-map";
    expect(await resolve({ repository: "OWNER/maps", issueNumber: 2 })).toBe("kentwood-map");
    expect(await resolve({ repository: "other/maps", issueNumber: 2 })).toBeUndefined();
    expect(await resolve({ repository: "owner/maps", issueNumber: 3 })).toBeUndefined();
    expect(() => createConfiguredIssueResolver("owner/maps", { "01": "kentwood-map" })).toThrow();
  });

  it("binds the GitHub session to authorization, a known Issue and one comment write", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      let writes = 0;
      const fakeFetch = vi.fn(async (url, options = {}) => {
        if (url === "https://github.com/login/oauth/access_token")
          return Response.json({
            access_token: "ghu_test_secret",
            token_type: "bearer",
            expires_in: 3600
          });
        if (url === "https://api.github.com/user")
          return Response.json({ id: 42, login: "reviewer" });
        if (url === "https://api.github.com/repos/owner/maps/issues/2" && options.method === "GET")
          return Response.json({
            number: 2,
            state: "open",
            repository_url: "https://api.github.com/repos/owner/maps"
          });
        if (url === "https://api.github.com/repos/owner/maps/collaborators/reviewer/permission")
          return Response.json({ permission: "write" });
        if (
          url === "https://api.github.com/repos/owner/maps/issues/2/comments" &&
          options.method === "POST"
        ) {
          writes += 1;
          return Response.json({ id: 123 }, { status: 201 });
        }
        throw new Error("Unexpected request");
      });
      const service = createCommentService({
        origin: "https://helper.example",
        repository: "owner/maps",
        clientId: "client_id",
        clientSecret: "secret",
        sessionStore: sessionStore(),
        commentJournal: createIssueCommentJournal(db),
        issueBindings: { 2: "kentwood-map" },
        fetchImplementation: fakeFetch,
        now: () => 1000000
      });
      const started = await service.authHandler(new Request("https://helper.example/auth/login"));
      const state = new URL(started.headers.get("location")).searchParams.get("state");
      const cookie = started.headers.get("set-cookie").split(";")[0];
      const callback = await service.authHandler(
        new Request(`https://helper.example/auth/callback?state=${state}&code=ok`, {
          headers: { cookie }
        })
      );
      expect(callback.status).toBe(303);
      expect(callback.headers.get("location")).toBe("https://helper.example/auth/complete");
      const sessionCookie = callback.headers
        .getSetCookie()
        .find((value) => value.startsWith("__Host-review_session="))
        .split(";")[0];
      const sessionResponse = await service.reviewHandler(
        new Request("https://helper.example/v1/session", {
          headers: { cookie: sessionCookie, origin: "https://helper.example" }
        })
      );
      const session = await sessionResponse.json();
      expect(session.authenticated).toBe(true);
      expect(JSON.stringify(session)).not.toContain("ghu_test_secret");
      const key = "42a1b2c3-9abc-4def-8abc-123456789abc";
      const body = {
        mapId: "kentwood-map",
        issueNumber: 2,
        comment: "<!-- georef-control-points:map=kentwood-map;issue=2 -->\nDraft",
        expiresAt: 1100000
      };
      const submit = (data, token = session.csrfToken) =>
        service.reviewHandler(
          new Request("https://helper.example/v1/issue-review-comments", {
            method: "POST",
            headers: {
              cookie: sessionCookie,
              origin: "https://helper.example",
              "content-type": "application/json",
              "x-csrf-token": token,
              "idempotency-key": key
            },
            body: JSON.stringify(data)
          })
        );
      expect((await submit(body, "incorrect-csrf")).status).toBe(403);
      expect(
        (
          await submit({
            ...body,
            mapId: "other-map",
            comment: body.comment.replace("kentwood-map", "other-map")
          })
        ).status
      ).toBe(403);
      expect((await submit(body)).status).toBe(200);
      expect((await submit(body)).status).toBe(200);
      expect(writes).toBe(1);
      expect(fakeFetch.mock.calls.some(([url]) => String(url).includes("ghu_test_secret"))).toBe(
        false
      );
    } finally {
      db.close();
    }
  });
});
