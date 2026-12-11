/* global Request, Response */
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { createReviewApi } from "../server/review-api.mjs";
import { createIssueCommentJournal } from "../server/issue-comment-journal.mjs";
import { createGitHubCommentPublisher } from "../server/github-comment-publisher.mjs";

const origin = "https://helper.example";
const csrf = "abcdefghijklmnopqrstuvwxyz123456";
const idempotencyKey = "00112233-4455-4677-8899-aabbccddeeff";
const record = "<!-- georef-control-points:map=sample-map;issue=42 -->\nReview round: 1";
const initialTime = 1700000000000;
const deadline = initialTime + 60000;

function fixture() {
  const db = new DatabaseSync(":memory:");
  const journal = createIssueCommentJournal(db);
  let time = initialTime;
  const now = () => time;
  const authorize = vi.fn(async () => ({ allowed: true, mapMatches: true }));
  const userToken = vi.fn(async () => "test-server-token");
  const github = vi.fn(async () => Response.json({ id: 101 }, { status: 201 }));
  const authenticate = vi.fn(async () => ({ actorId: "reviewer-1", csrfToken: csrf }));
  const factory = vi.fn(async () => ({
    issueCommentPublisher: createGitHubCommentPublisher({
      repository: "owner/repo",
      authorize,
      userToken,
      journal,
      fetchImplementation: github,
      now
    })
  }));
  const api = createReviewApi({
    allowedOrigin: origin,
    authenticate,
    createRequestAdapters: factory,
    now
  });
  return {
    db,
    journal,
    authorize,
    userToken,
    github,
    authenticate,
    factory,
    api,
    advance: (ms) => {
      time += ms;
    }
  };
}

function request({
  comment = record,
  mapId = "sample-map",
  issueNumber = 42,
  expiresAt = deadline,
  key = idempotencyKey,
  token = csrf,
  source = origin,
  extra
} = {}) {
  return new Request(origin + "/v1/issue-review-comments", {
    method: "POST",
    headers: {
      Origin: source,
      "Content-Type": "application/json",
      "X-CSRF-Token": token,
      "Idempotency-Key": key
    },
    body: JSON.stringify({ mapId, issueNumber, comment, expiresAt, ...extra })
  });
}

describe("authenticated one-shot Issue comments", () => {
  it("posts once, confirms a replay, and detects changed content", async () => {
    const f = fixture();
    try {
      expect(await (await f.api(request())).json()).toEqual({ status: "posted", commentId: 101 });
      expect(await (await f.api(request())).json()).toEqual({ status: "posted", commentId: 101 });
      expect((await f.api(request({ comment: record + " changed" }))).status).toBe(409);
      expect((await f.api(request({ expiresAt: deadline + 1 }))).status).toBe(409);
      expect(f.github).toHaveBeenCalledTimes(1);
      const [url, options] = f.github.mock.calls[0];
      expect(url).toBe("https://api.github.com/repos/owner/repo/issues/42/comments");
      expect(options.method).toBe("POST");
      expect(options.redirect).toBe("error");
      expect(JSON.parse(options.body)).toEqual({ body: record });
      expect(f.authorize).toHaveBeenCalledTimes(4);
    } finally {
      f.db.close();
    }
  });

  it("does not retry an ambiguous write", async () => {
    const f = fixture();
    try {
      f.github.mockRejectedValueOnce(new Error("test-server-token"));
      const first = await (await f.api(request())).json();
      expect(first).toEqual({ error: "outcome_unknown" });
      expect(JSON.stringify(first)).not.toContain("test-server-token");
      expect(await (await f.api(request())).json()).toEqual({ error: "outcome_unknown" });
      expect(f.github).toHaveBeenCalledTimes(1);
    } finally {
      f.db.close();
    }
  });

  it("rejects missing, expired, and excessive deadlines before posting", async () => {
    const f = fixture();
    try {
      expect((await f.api(request({ extra: { expiresAt: undefined } }))).status).toBe(400);
      expect((await f.api(request({ expiresAt: initialTime }))).status).toBe(400);
      expect((await f.api(request({ expiresAt: initialTime + 300001 }))).status).toBe(400);
      expect(f.authorize).not.toHaveBeenCalled();
      expect(f.github).not.toHaveBeenCalled();
    } finally {
      f.db.close();
    }
  });

  it("does not post when the deadline passes during authorization", async () => {
    const f = fixture();
    try {
      f.authorize.mockImplementationOnce(async () => {
        f.advance(60000);
        return { allowed: true, mapMatches: true };
      });
      expect(await (await f.api(request())).json()).toEqual({ error: "outcome_unknown" });
      expect(f.github).not.toHaveBeenCalled();
      expect(f.db.prepare("SELECT count(*) AS n FROM issue_comments").get().n).toBe(0);
    } finally {
      f.db.close();
    }
  });

  it("does not post if the deadline passes after claiming and never repeats that claim", async () => {
    const f = fixture();
    try {
      const claim = f.journal.claim;
      f.journal.claim = async (context) => {
        const result = claim(context);
        f.advance(60000);
        return result;
      };
      expect(await (await f.api(request())).json()).toEqual({ error: "outcome_unknown" });
      expect(f.github).not.toHaveBeenCalled();
      expect(f.db.prepare("SELECT state FROM issue_comments").get().state).toBe("unknown");
      expect((await f.api(request())).status).toBe(400);
      expect(f.github).not.toHaveBeenCalled();
    } finally {
      f.db.close();
    }
  });

  it("allows only one POST when the same request arrives concurrently", async () => {
    const f = fixture();
    try {
      let release;
      const responseReady = new Promise((resolve) => {
        release = resolve;
      });
      f.github.mockImplementationOnce(async () => {
        await responseReady;
        return Response.json({ id: 102 }, { status: 201 });
      });
      const first = f.api(request());
      // Wait until the first request has claimed its operation and started POST.
      await vi.waitFor(() => expect(f.github).toHaveBeenCalledTimes(1));
      const duplicate = await f.api(request());
      expect(await duplicate.json()).toEqual({ error: "outcome_unknown" });
      release();
      expect(await (await first).json()).toEqual({ status: "posted", commentId: 102 });
      expect(f.github).toHaveBeenCalledTimes(1);
    } finally {
      f.db.close();
    }
  });

  it("fails closed when GitHub permission, map binding, or token is unavailable", async () => {
    const f = fixture();
    try {
      f.authorize.mockResolvedValueOnce({ allowed: false, mapMatches: true });
      expect((await f.api(request())).status).toBe(403);
      f.authorize.mockResolvedValueOnce({ allowed: true, mapMatches: false });
      expect((await f.api(request())).status).toBe(403);
      f.userToken.mockResolvedValueOnce(undefined);
      expect((await f.api(request())).status).toBe(403);
      expect(f.github).not.toHaveBeenCalled();
    } finally {
      f.db.close();
    }
  });

  it("treats an invalid GitHub success response as uncertain and never repeats the POST", async () => {
    const f = fixture();
    try {
      f.github.mockResolvedValueOnce(Response.json({ id: "bad" }, { status: 201 }));
      expect(await (await f.api(request())).json()).toEqual({ error: "outcome_unknown" });
      expect(await (await f.api(request())).json()).toEqual({ error: "outcome_unknown" });
      expect(f.github).toHaveBeenCalledTimes(1);
    } finally {
      f.db.close();
    }
  });

  it("rejects wrong origin, CSRF, malformed or mismatched markers before publishing", async () => {
    const f = fixture();
    try {
      expect((await f.api(request({ source: "https://evil.example" }))).status).toBe(403);
      expect((await f.api(request({ token: "bad" }))).status).toBe(403);
      expect((await f.api(request({ mapId: "different-map" }))).status).toBe(400);
      expect((await f.api(request({ issueNumber: 43 }))).status).toBe(400);
      expect(
        (await f.api(request({ comment: record + "\n<!-- georef-control-points:fake -->" }))).status
      ).toBe(400);
      expect((await f.api(request({ comment: record + "x".repeat(16001) }))).status).toBe(400);
      expect((await f.api(request({ extra: { closeIssue: true } }))).status).toBe(400);
      expect(f.github).not.toHaveBeenCalled();
    } finally {
      f.db.close();
    }
  });

  it("rechecks authorization for every request and isolates actor bindings", async () => {
    const f = fixture();
    try {
      f.authorize.mockResolvedValueOnce({ allowed: true, mapMatches: false });
      expect((await f.api(request())).status).toBe(403);
      expect(f.github).not.toHaveBeenCalled();
      expect((await f.api(request())).status).toBe(200);
      f.authenticate.mockResolvedValueOnce({ actorId: "reviewer-2", csrfToken: csrf });
      expect((await f.api(request())).status).toBe(200);
      expect(f.github).toHaveBeenCalledTimes(2);
      expect(f.factory).toHaveBeenCalledTimes(3);
    } finally {
      f.db.close();
    }
  });
});
