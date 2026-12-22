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

describe("experimental GitHub Issue writer", () => {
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

  it("retires separate Issue creation without accessing GitHub or revision adapters", async () => {
    const { writer, journal, revisionStore, revisionJournal, fetchImplementation } = setup();
    expect(await writer.createRevisionIssue(context)).toEqual({
      created: false,
      reason: "separate-issue-workflow-retired"
    });
    expect(fetchImplementation).not.toHaveBeenCalled();
    expect(journal.readOwned).not.toHaveBeenCalled();
    expect(revisionStore.getPublishable).not.toHaveBeenCalled();
    expect(revisionJournal.claim).not.toHaveBeenCalled();
  });

  it("does not create an Issue even after the prior Issue is closed or on replay", async () => {
    const { writer, revisionStore, revisionJournal, fetchImplementation, counts } = setup();
    expect(await writer.closeIssue(context)).toEqual({ closed: true });
    fetchImplementation.mockClear();
    for (const draft of [context, context, { ...context, issueNumber: 0 }]) {
      expect(await writer.createRevisionIssue(draft)).toEqual({
        created: false,
        reason: "separate-issue-workflow-retired"
      });
    }
    expect(fetchImplementation).not.toHaveBeenCalled();
    expect(revisionStore.getPublishable).not.toHaveBeenCalled();
    expect(revisionJournal.claim).not.toHaveBeenCalled();
    expect(counts().postCount).toBe(0);
  });
});
