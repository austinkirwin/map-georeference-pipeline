import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearCommentAttempt,
  hasUnresolvedCommentAttempt,
  markCommentAttempt,
  reviewHelperOrigin,
  sendCommentToHelper,
  unresolvedCommentTarget,
  type CommentDraft
} from "./commentHandoff";

const draft: CommentDraft = {
  mapId: "test-map",
  issueNumber: 42,
  reviewRound: 2,
  comment: "<!-- georef-control-points:map=test-map;issue=42 -->\nDraft review"
};
const nonce = "f47ac10b-58cc-4372-a567-0e02b2c3d479";

function fixture(blocked = false) {
  let listener: ((event: MessageEvent) => void) | undefined;
  const popup = { closed: false, postMessage: vi.fn(), close: vi.fn() };
  const host = {
    crypto: { randomUUID: () => nonce },
    addEventListener: (_type: string, callback: (event: MessageEvent) => void) => {
      listener = callback;
    },
    removeEventListener: () => {
      listener = undefined;
    },
    open: vi.fn(() => (blocked ? null : popup)),
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval
  } as unknown as Window;
  function send(origin: string, source: unknown, data: unknown) {
    listener?.({ origin, source, data } as MessageEvent);
  }
  return { host, popup, send };
}

afterEach(() => vi.useRealTimers());

describe("hosted Issue comment handoff", () => {
  it("accepts only an HTTPS origin without credentials, path, query, or fragment", () => {
    expect(reviewHelperOrigin("https://helper.example/")).toBe("https://helper.example");
    for (const invalid of [
      "http://helper.example",
      "https://u:p@helper.example",
      "https://helper.example/path",
      "https://helper.example/?token=x",
      "https://helper.example/#x"
    ]) {
      expect(reviewHelperOrigin(invalid)).toBeUndefined();
    }
  });

  it("sends the draft once only to the exact helper window and accepts only its matching result", async () => {
    vi.useFakeTimers();
    const { host, popup, send } = fixture();
    const result = sendCommentToHelper("https://helper.example", draft, host);
    send("https://evil.example", popup, { type: "georef-helper-ready", version: 1 });
    send("https://helper.example", {}, { type: "georef-helper-ready", version: 1 });
    expect(popup.postMessage).not.toHaveBeenCalled();
    send("https://helper.example", popup, { type: "georef-helper-ready", version: 1 });
    send("https://helper.example", popup, { type: "georef-helper-ready", version: 1 });
    expect(popup.postMessage).toHaveBeenCalledTimes(1);
    expect(popup.postMessage).toHaveBeenCalledWith(
      {
        type: "georef-submit-comment",
        version: 1,
        nonce,
        expiresAt: Date.now() + 4 * 60 * 1000,
        ...draft
      },
      "https://helper.example"
    );
    send("https://helper.example", popup, {
      type: "georef-comment-result",
      version: 1,
      nonce: "wrong",
      status: "posted"
    });
    send("https://evil.example", popup, {
      type: "georef-comment-result",
      version: 1,
      nonce,
      status: "posted"
    });
    send("https://helper.example", popup, {
      type: "georef-comment-result",
      version: 1,
      nonce,
      status: "posted",
      extra: true
    });
    send("https://helper.example", popup, {
      type: "georef-comment-result",
      version: 1,
      nonce,
      status: "posted"
    });
    await expect(result).resolves.toBe("posted");
    expect(host.open).toHaveBeenCalledWith(
      "https://helper.example/review/comment",
      "_blank",
      "popup,width=640,height=760"
    );
  });

  it("reports a closed popup after delivery as unknown and never retries", async () => {
    vi.useFakeTimers();
    const { host, popup, send } = fixture();
    const result = sendCommentToHelper("https://helper.example", draft, host);
    send("https://helper.example", popup, { type: "georef-helper-ready", version: 1 });
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(500);
    await expect(result).resolves.toBe("unknown");
    expect(popup.postMessage).toHaveBeenCalledTimes(1);
    expect(popup.close).toHaveBeenCalledTimes(1);
  });

  it("closes a still-open helper on timeout and reports an unknown outcome", async () => {
    vi.useFakeTimers();
    const { host, popup, send } = fixture();
    const result = sendCommentToHelper("https://helper.example", draft, host);
    send("https://helper.example", popup, { type: "georef-helper-ready", version: 1 });
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    await expect(result).resolves.toBe("unknown");
    expect(popup.close).toHaveBeenCalledTimes(1);
    expect(popup.postMessage).toHaveBeenCalledTimes(1);
  });

  it("reports blocked or closed-before-delivery windows without posting", async () => {
    vi.useFakeTimers();
    const blocked = fixture(true);
    await expect(sendCommentToHelper("https://helper.example", draft, blocked.host)).resolves.toBe(
      "popup-blocked"
    );
    const closed = fixture();
    const result = sendCommentToHelper("https://helper.example", draft, closed.host);
    closed.popup.closed = true;
    await vi.advanceTimersByTimeAsync(500);
    await expect(result).resolves.toBe("not-sent");
    expect(closed.popup.postMessage).not.toHaveBeenCalled();
  });

  it("persists an unresolved per-tab marker until explicitly cleared", () => {
    const data = new Map<string, string>();
    const storage = {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => {
        data.set(key, value);
      },
      removeItem: (key: string) => {
        data.delete(key);
      }
    } as Storage;
    expect(hasUnresolvedCommentAttempt(storage)).toBe(false);
    markCommentAttempt(storage, { mapId: "test-map", issueNumber: 42 });
    expect(hasUnresolvedCommentAttempt(storage)).toBe(true);
    expect(() => markCommentAttempt(storage, { mapId: "test-map", issueNumber: 42 })).toThrow();
    expect(unresolvedCommentTarget(storage)).toEqual({ mapId: "test-map", issueNumber: 42 });
    expect([...data.values()]).toEqual(['{"mapId":"test-map","issueNumber":42}']);
    clearCommentAttempt(storage);
    expect(hasUnresolvedCommentAttempt(storage)).toBe(false);
  });
});
