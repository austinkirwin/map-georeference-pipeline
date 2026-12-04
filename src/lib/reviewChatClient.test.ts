import { describe, expect, it, vi } from "vitest";
import { freezeChatMessage, getReviewChat, sendReviewChatMessage } from "./reviewChatClient";

const origin = "https://review.example";
const submissionId = "ab".repeat(32);
const messageId = "cd".repeat(32);
const cursor = "ef".repeat(32);
const key = "00112233-4455-4677-8899-aabbccddeeff";
const csrf = "abcdefghijklmnopqrstuvwxyz123456";
const session = {
  ok: true,
  status: 200,
  json: async () => ({ authenticated: true, csrfToken: csrf })
};
const snapshot = {
  status: "running",
  messages: [{ id: messageId, role: "assistant", text: "Draft only.", providerSecret: "private" }],
  nextCursor: cursor,
  sessionId: "provider-session-id"
};

describe("dedicated review chat client", () => {
  it("accepts only bounded app-local IDs and filters provider metadata", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(session)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => snapshot
      });
    const result = await getReviewChat(origin, submissionId, fetcher, cursor);
    expect(result).toEqual({
      kind: "snapshot",
      snapshot: {
        status: "running",
        messages: [{ id: messageId, role: "assistant", text: "Draft only." }],
        nextCursor: cursor
      }
    });
    expect(fetcher.mock.calls[1][0]).toBe(
      `${origin}/v1/review-sessions/${submissionId}?after=${cursor}`
    );
    expect(JSON.stringify(result)).not.toContain("provider-session-id");
    expect(JSON.stringify(result)).not.toContain("providerSecret");
  });

  it("rejects raw provider IDs, bad cursors, oversized text and duplicate IDs", async () => {
    const invalids = [
      { ...snapshot, nextCursor: "provider-session-id" },
      { ...snapshot, messages: [{ id: "provider-message-id", role: "assistant", text: "x" }] },
      { ...snapshot, messages: [{ id: messageId, role: "assistant", text: "x".repeat(20001) }] },
      { ...snapshot, messages: [snapshot.messages[0], snapshot.messages[0]] }
    ];
    for (const value of invalids) {
      const fetcher = vi
        .fn()
        .mockResolvedValueOnce(session)
        .mockResolvedValueOnce({ ok: true, status: 200, json: async () => value });
      expect(await getReviewChat(origin, submissionId, fetcher)).toEqual({ kind: "unavailable" });
    }
    const fetcher = vi.fn();
    expect(await getReviewChat(origin, submissionId, fetcher, "provider-cursor")).toEqual({
      kind: "unavailable"
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("binds a follow-up to the exact chat and key and treats an uncertain POST as indeterminate", async () => {
    const frozen = freezeChatMessage(origin, submissionId, "Check Fit 2", key);
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(session)
      .mockResolvedValueOnce({
        ok: true,
        status: 202,
        json: async () => ({ accepted: true })
      });
    expect(await sendReviewChatMessage(origin, submissionId, frozen, fetcher)).toEqual({
      kind: "accepted"
    });
    expect(fetcher.mock.calls[1][1]).toMatchObject({
      credentials: "include",
      headers: { "Idempotency-Key": key, "X-CSRF-Token": csrf },
      body: frozen.body
    });
    const failed = vi
      .fn()
      .mockResolvedValueOnce(session)
      .mockRejectedValueOnce(new Error("timeout"));
    expect(await sendReviewChatMessage(origin, submissionId, frozen, failed)).toEqual({
      kind: "indeterminate"
    });
    const wrong = vi.fn();
    expect(await sendReviewChatMessage(origin, "12".repeat(32), frozen, wrong)).toEqual({
      kind: "unavailable"
    });
    expect(wrong).not.toHaveBeenCalled();
  });
});
