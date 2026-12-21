/* global Response */
import { Buffer } from "node:buffer";
import { describe, expect, it, vi } from "vitest";
import { createGitHubIssueWriter } from "../server/github-issue-writer.mjs";

const submissionId = "a".repeat(64);
const revisionId = "b".repeat(64);
const context = {
  repository: "owner/maps",
  actorId: "reviewer",
  issueNumber: 15,
  mapId: "kentwood-map",
  round: 1,
  submissionId,
  chatRef: "private-session"
};

function setup({ deliveryState = "delivered", permit = true } = {}) {
  let closeState = "new";
  let revisionState = "new";
  let githubState = "open";
  let patchCount = 0;
  let postCount = 0;
  let patchFailure = false;
  let postFailure = false;
  const journal = {
    readOwned: vi.fn(async (_id, identity) =>
      identity.actorId === "reviewer" && identity.repository === "owner/maps"
        ? {
            deliveryState,
            closeState,
            chatRef: "private-session",
            submissionBytes: Buffer.from(JSON.stringify(context))
          }
        : undefined
    ),
    claimClose: vi.fn(async () => {
      if (closeState === "closed") return { status: "previously_completed" };
      if (closeState !== "new") return { status: "unknown" };
      closeState = "in_progress";
      return { status: "claimed" };
    }),
    recordClose: vi.fn(async (_id, state) => {
      closeState = state;
      return { status: "recorded" };
    })
  };
  const revisionJournal = {
    claim: vi.fn(async () => {
      if (revisionState !== "new") return { status: "unknown" };
      revisionState = "in_progress";
      return { status: "claimed" };
    }),
    record: vi.fn(async ({ outcome }) => {
      revisionState = outcome;
      return { status: "recorded" };
    })
  };
  let binding;
  const revisionStore = {
    getPublishable: vi.fn(async () => ({
      validated: true,
      publicationAuthorized: true,
      availableInPicker: true,
      issueBinding: { strategy: "trusted-revision-resolver", prepared: true },
      revisionId
    })),
    bindCreatedIssue: vi.fn(async (value) => {
      binding = {
        repository: value.repository,
        mapId: value.mapId,
        revisionId: value.revisionId,
        submissionId: value.submissionId,
        issueNumber: value.issueNumberCreated
      };
      return { status: "bound" };
    }),
    resolveIssueBinding: vi.fn(async () => binding)
  };
  const fetchImplementation = vi.fn(async (url, options) => {
    expect(url.startsWith("https://api.github.com/repos/owner/maps/issues")).toBe(true);
    if (options.method === "GET") return Response.json({ number: 15, state: githubState });
    if (options.method === "PATCH") {
      patchCount += 1;
      if (patchFailure) throw new Error("network");
      githubState = "closed";
      return Response.json({ number: 15, state: "closed" });
    }
    if (options.method === "POST") {
      postCount += 1;
      if (postFailure) throw new Error("network");
      return Response.json({ number: 16 });
    }
    throw new Error("unexpected request");
  });
  const writer = createGitHubIssueWriter({
    repository: "owner/maps",
    pickerUrl: "https://picker.example/",
    authorize: async () => ({ allowed: permit, mapMatches: permit }),
    userToken: async () => "test-token",
    journal,
    revisionStore,
    revisionJournal,
    fetchImplementation
  });
  return {
    writer,
    journal,
    revisionStore,
    revisionJournal,
    fetchImplementation,
    reopen: () => {
      githubState = "open";
    },
    failPatch: () => {
      patchFailure = true;
    },
    failPost: () => {
      postFailure = true;
    },
    counts: () => ({ patchCount, postCount, closeState, revisionState })
  };
}

describe("separate GitHub review Issue writer", () => {
  it("closes only a delivered, authorized, journal-claimed submission", async () => {
    const { writer, counts, fetchImplementation } = setup();
    expect(await writer.closeIssue(context)).toEqual({ closed: true });
    expect(counts().patchCount).toBe(1);
    expect(
      fetchImplementation.mock.calls.every(([, options]) => options.redirect === "error")
    ).toBe(true);
    expect(fetchImplementation.mock.calls.every(([, options]) => Boolean(options.signal))).toBe(
      true
    );
    const denied = setup({ permit: false });
    expect(await denied.writer.closeIssue(context)).toEqual({ closed: false });
    expect(denied.fetchImplementation).not.toHaveBeenCalled();
    const undelivered = setup({ deliveryState: "in_progress" });
    expect(await undelivered.writer.closeIssue(context)).toEqual({ closed: false });
    expect(undelivered.fetchImplementation).not.toHaveBeenCalled();
  });

  it("never closes a reopened Issue on replay and reports its fresh state", async () => {
    const { writer, counts, reopen } = setup();
    expect(await writer.closeIssue(context)).toEqual({ closed: true });
    reopen();
    expect(await writer.closeIssue(context)).toEqual({ closed: false });
    expect(counts().patchCount).toBe(1);
  });

  it("marks ambiguous closure as unknown and does not repeat the write", async () => {
    const { writer, counts, failPatch } = setup();
    failPatch();
    expect(await writer.closeIssue(context)).toEqual({ closed: false });
    expect(counts().closeState).toBe("unknown");
    expect(await writer.closeIssue(context)).toEqual({ closed: false });
    expect(counts().patchCount).toBe(1);
  });

  it("rejects oversized or secret-bearing upstream responses without exposing them", async () => {
    const { writer, fetchImplementation, counts } = setup();
    fetchImplementation.mockResolvedValueOnce(
      new Response("test-token" + "x".repeat(128 * 1024), {
        headers: { "Content-Type": "application/json" }
      })
    );
    const result = await writer.closeIssue(context);
    expect(result).toEqual({ closed: false });
    expect(JSON.stringify(result)).not.toContain("test-token");
    expect(counts().closeState).toBe("unknown");
    expect(await writer.closeIssue(context)).toEqual({ closed: false });
    expect(fetchImplementation).toHaveBeenCalledTimes(1);
  });

  it("requires a publishable revision before creating the next Issue", async () => {
    const { writer, revisionStore, fetchImplementation, counts } = setup();
    expect(await writer.createRevisionIssue(context)).toEqual({ created: false });
    expect(fetchImplementation).not.toHaveBeenCalled();
    expect(await writer.closeIssue(context)).toEqual({ closed: true });
    fetchImplementation.mockClear();
    revisionStore.getPublishable.mockResolvedValueOnce({
      validated: true,
      publicationAuthorized: true,
      availableInPicker: false,
      revisionId
    });
    expect(await writer.createRevisionIssue(context)).toEqual({ created: false });
    expect(fetchImplementation).not.toHaveBeenCalled();
    expect(await writer.createRevisionIssue(context)).toEqual({ created: true, issueNumber: 16 });
    const request = fetchImplementation.mock.calls.find(([, options]) => options.method === "POST");
    const body = JSON.parse(request[1].body);
    expect(body.title).toContain("round 2");
    expect(body.body).toContain("revision=" + revisionId);
    expect(body.body).toContain("## [Open Review Page](https://picker.example/");
    expect(body.body).not.toContain("private-session");
    expect(revisionStore.bindCreatedIssue).toHaveBeenCalledWith(
      expect.objectContaining({ revisionId, issueNumberCreated: 16 })
    );
    expect(await writer.createRevisionIssue(context)).toEqual({ created: false });
    expect(counts().postCount).toBe(1);
  });

  it("does not retry a revision Issue whose creation outcome is unknown", async () => {
    const { writer, counts, failPost } = setup();
    expect(await writer.closeIssue(context)).toEqual({ closed: true });
    failPost();
    expect(await writer.createRevisionIssue(context)).toEqual({ created: false });
    expect(counts().revisionState).toBe("unknown");
    expect(await writer.createRevisionIssue(context)).toEqual({ created: false });
    expect(counts().postCount).toBe(1);
  });

  it("does not create an Issue without an explicit prepared resolver or when the prior Issue reopens", async () => {
    const { writer, revisionStore, fetchImplementation, counts, reopen } = setup();
    expect(await writer.closeIssue(context)).toEqual({ closed: true });
    revisionStore.getPublishable.mockResolvedValueOnce({
      validated: true,
      publicationAuthorized: true,
      availableInPicker: true,
      revisionId
    });
    expect(await writer.createRevisionIssue(context)).toEqual({ created: false });
    expect(counts().postCount).toBe(0);
    reopen();
    expect(await writer.createRevisionIssue(context)).toEqual({ created: false });
    expect(counts().postCount).toBe(0);
    expect(
      fetchImplementation.mock.calls.filter(([, options]) => options.method === "POST")
    ).toHaveLength(0);
  });

  it("reports an existing Issue for reconciliation when the resolver cannot bind it", async () => {
    const { writer, revisionStore, counts } = setup();
    expect(await writer.closeIssue(context)).toEqual({ closed: true });
    revisionStore.resolveIssueBinding.mockResolvedValueOnce(undefined);
    expect(await writer.createRevisionIssue(context)).toEqual({
      created: false,
      issueNumber: 16,
      reason: "binding-unconfirmed"
    });
    expect(await writer.createRevisionIssue(context)).toEqual({ created: false });
    expect(counts().postCount).toBe(1);
  });
});
