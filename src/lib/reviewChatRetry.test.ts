import { describe, expect, it, vi } from "vitest";
import { freezeChatMessage, sendReviewChatMessage } from "./reviewChatClient";

const origin = "https://review.example";
const id = "a".repeat(64);
const key = "12345678-1234-4234-8234-123456789abc";
const session = {
  ok: true,
  status: 200,
  json: async () => ({ authenticated: true, csrfToken: "abcdefghijklmnopqrstuvwxyz123456" })
};

describe("review chat retry safety", () => {
  it("does not send a message when authentication fails", async () => {
    const fetcher = vi.fn().mockResolvedValue({ ok: false, status: 401 });
    expect(
      await sendReviewChatMessage(origin, id, freezeChatMessage(origin, id, "hello", key), fetcher)
    ).toEqual({ kind: "authentication" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("retries the exact same body and idempotency key after an uncertain response", async () => {
    const frozen = freezeChatMessage(origin, id, "Please check point 3", key);
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(session)
      .mockRejectedValueOnce(new Error("lost"))
      .mockResolvedValueOnce(session)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ accepted: true }) });
    expect(await sendReviewChatMessage(origin, id, frozen, fetcher)).toEqual({
      kind: "indeterminate"
    });
    expect(await sendReviewChatMessage(origin, id, frozen, fetcher)).toEqual({ kind: "accepted" });
    expect(fetcher.mock.calls[1][1]).toEqual(fetcher.mock.calls[3][1]);
    expect(fetcher.mock.calls[1][1]).toMatchObject({
      body: frozen.body,
      headers: { "Idempotency-Key": key }
    });
  });

  it("bounds input and rejects an unconfirmed success", async () => {
    expect(() => freezeChatMessage(origin, id, " ", key)).toThrow();
    expect(() => freezeChatMessage(origin, id, "x".repeat(8001), key)).toThrow();
    expect(() => freezeChatMessage("http://example.com", id, "hello", key)).toThrow();
    const frozen = freezeChatMessage(origin, id, "hello", key);
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(session)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ accepted: false }) });
    expect(await sendReviewChatMessage(origin, id, frozen, fetcher)).toEqual({
      kind: "indeterminate"
    });
  });
});
