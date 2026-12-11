/* global AbortSignal, ReadableStream, Response */
import { describe, expect, it, vi } from "vitest";
import { createGithubReviewAuthorizer } from "./github-review-authorizer.mjs";

const context = {
  repository: "owner/repo",
  actorId: "123",
  issueNumber: 42,
  mapId: "sample-map",
  round: 1
};
const user = { id: 123, login: "reviewer" };
const issue = {
  number: 42,
  state: "open",
  repository_url: "https://api.github.com/repos/owner/repo"
};
const permission = { permission: "write", role_name: "write" };
const response = (value, ok = true) =>
  new Response(JSON.stringify(value), { status: ok ? 200 : 500 });

function fixture() {
  const getUserToken = vi.fn(async () => "private-token");
  const resolveIssueBinding = vi.fn(async () => "sample-map");
  const fetchImplementation = vi
    .fn()
    .mockResolvedValueOnce(response(user))
    .mockResolvedValueOnce(response(issue))
    .mockResolvedValueOnce(response(permission));
  const authorize = createGithubReviewAuthorizer({
    repository: "owner/repo",
    getUserToken,
    resolveIssueBinding,
    fetchImplementation
  });
  return { authorize, fetchImplementation, getUserToken, resolveIssueBinding };
}

describe("read-only GitHub review authorization", () => {
  it("checks the configured repository, actual user identity, Issue and collaborator permission", async () => {
    const f = fixture();
    expect(await f.authorize(context)).toEqual({ allowed: true, mapMatches: true });
    expect(f.resolveIssueBinding).toHaveBeenCalledWith({
      repository: "owner/repo",
      issueNumber: 42
    });
    expect(f.getUserToken).toHaveBeenCalledWith("123");
    expect(f.fetchImplementation.mock.calls.map(([url]) => url)).toEqual([
      "https://api.github.com/user",
      "https://api.github.com/repos/owner/repo/issues/42",
      "https://api.github.com/repos/owner/repo/collaborators/reviewer/permission"
    ]);
    for (const [, options] of f.fetchImplementation.mock.calls) {
      expect(options.method).toBe("GET");
      expect(options.redirect).toBe("error");
      expect(options.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it("stops oversized streamed and declared responses before accepting authorization", async () => {
    const f = fixture();
    const cancel = vi.fn();
    let chunks = 0;
    const stream = new ReadableStream({
      pull(controller) {
        chunks++;
        controller.enqueue(new Uint8Array(256 * 1024));
      },
      cancel
    });
    f.fetchImplementation.mockReset().mockResolvedValueOnce(new Response(stream));
    expect(await f.authorize(context)).toEqual({ allowed: false, mapMatches: false });
    expect(cancel).toHaveBeenCalledOnce();
    expect(chunks).toBeLessThanOrEqual(4);
    expect(f.fetchImplementation).toHaveBeenCalledTimes(1);

    f.fetchImplementation
      .mockReset()
      .mockResolvedValueOnce(
        new Response("{}", { headers: { "content-length": String(512 * 1024 + 1) } })
      );
    expect(await f.authorize(context)).toEqual({ allowed: false, mapMatches: false });
    expect(f.fetchImplementation).toHaveBeenCalledTimes(1);
  });

  it("rejects wrong repository, untrusted map binding and malformed identifiers before GitHub calls", async () => {
    const f = fixture();
    expect(await f.authorize({ ...context, repository: "elsewhere/repo" })).toEqual({
      allowed: false,
      mapMatches: false
    });
    expect(await f.authorize({ ...context, actorId: "../user" })).toEqual({
      allowed: false,
      mapMatches: false
    });
    expect(await f.authorize({ ...context, issueNumber: 0 })).toEqual({
      allowed: false,
      mapMatches: false
    });
    f.resolveIssueBinding.mockResolvedValueOnce("another-map");
    expect(await f.authorize(context)).toEqual({ allowed: false, mapMatches: false });
    expect(f.fetchImplementation).not.toHaveBeenCalled();
    expect(f.getUserToken).not.toHaveBeenCalled();
  });

  it("does not authorize a different token user, pull request or another repository's Issue", async () => {
    for (const changedIssue of [
      { ...issue, pull_request: {} },
      { ...issue, repository_url: "https://api.github.com/repos/other/repo" }
    ]) {
      const f = fixture();
      f.fetchImplementation
        .mockReset()
        .mockResolvedValueOnce(response(user))
        .mockResolvedValueOnce(response(changedIssue));
      expect(await f.authorize(context)).toEqual({ allowed: false, mapMatches: true });
      expect(f.fetchImplementation).toHaveBeenCalledTimes(2);
    }
    const f = fixture();
    f.fetchImplementation.mockReset().mockResolvedValueOnce(response({ ...user, id: 999 }));
    expect(await f.authorize(context)).toEqual({ allowed: false, mapMatches: true });
    expect(f.fetchImplementation).toHaveBeenCalledTimes(1);
  });

  it("can require an open Issue for the review-comment queue without changing other workflows", async () => {
    for (const [requireOpen, state, allowed] of [
      [true, "open", true],
      [true, "closed", false],
      [true, undefined, false],
      [false, "closed", true]
    ]) {
      const fetchImplementation = vi
        .fn()
        .mockResolvedValueOnce(response(user))
        .mockResolvedValueOnce(response({ ...issue, state }))
        .mockResolvedValueOnce(response(permission));
      const authorize = createGithubReviewAuthorizer({
        repository: "owner/repo",
        getUserToken: async () => "private-token",
        resolveIssueBinding: async () => "sample-map",
        requireOpen,
        fetchImplementation
      });
      expect((await authorize(context)).allowed).toBe(allowed);
    }
    expect(() =>
      createGithubReviewAuthorizer({
        repository: "owner/repo",
        getUserToken: async () => "private-token",
        resolveIssueBinding: async () => "sample-map",
        requireOpen: "yes"
      })
    ).toThrow();
  });

  it("accepts triage role while denying read-only collaborators", async () => {
    for (const [role_name, allowed] of [
      ["triage", true],
      ["read", false]
    ]) {
      const f = fixture();
      f.fetchImplementation
        .mockReset()
        .mockResolvedValueOnce(response(user))
        .mockResolvedValueOnce(response(issue))
        .mockResolvedValueOnce(response({ permission: "read", role_name }));
      expect(await f.authorize(context)).toEqual({ allowed, mapMatches: true });
    }
  });

  it("fails closed without exposing tokens on errors and rejects unsafe configuration", async () => {
    const f = fixture();
    f.fetchImplementation.mockReset().mockRejectedValueOnce(new Error("private-token"));
    const result = await f.authorize(context);
    expect(result.allowed).toBe(false);
    expect(JSON.stringify(result)).not.toContain("private-token");
    expect(() =>
      createGithubReviewAuthorizer({
        repository: "owner/..",
        getUserToken: f.getUserToken,
        resolveIssueBinding: f.resolveIssueBinding
      })
    ).toThrow();
    expect(() =>
      createGithubReviewAuthorizer({ repository: "owner/repo", getUserToken: f.getUserToken })
    ).toThrow();
  });
});
