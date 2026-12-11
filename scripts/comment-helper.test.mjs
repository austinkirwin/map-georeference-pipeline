/* global AbortSignal, Request, Response */
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { createCommentHelperHandler } from "../server/comment-helper.mjs";

const pagesOrigin = "https://maps.example";
const nonce = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
const draft = {
  type: "georef-submit-comment",
  version: 1,
  nonce,
  expiresAt: 1240000,
  mapId: "test-map",
  issueNumber: 42,
  reviewRound: 1,
  comment: "<!-- georef-control-points:map=test-map;issue=42 -->\nReview"
};

function clientFixture(responses) {
  const events = {};
  let now = 1000000;
  const nodes = Object.fromEntries(
    ["status", "summary", "preview", "sign-in", "resume"].map((id) => [
      id,
      {
        hidden: ["preview", "sign-in", "resume"].includes(id),
        disabled: false,
        textContent: "",
        value: "",
        addEventListener(name, callback) {
          events[`${id}:${name}`] = callback;
        }
      }
    ])
  );
  const opener = { postMessage: vi.fn() };
  const window = {
    opener,
    addEventListener(name, callback) {
      events[name] = callback;
    }
  };
  const fetch = vi.fn(async () => {
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next;
  });
  const source = readFileSync(
    new URL("../server/comment-helper-browser.js", import.meta.url),
    "utf8"
  );
  runInNewContext(`${source}\nstartCommentHelper(${JSON.stringify(pagesOrigin)});`, {
    window,
    document: { getElementById: (id) => nodes[id] },
    fetch,
    AbortSignal,
    Date: { now: () => now }
  });
  return { nodes, opener, window, fetch, events, advance: (ms) => (now += ms) };
}

function message(fixture, data = draft, origin = pagesOrigin, source = fixture.opener) {
  fixture.events.message({ data, origin, source });
}

describe("comment helper", () => {
  it("serves only fixed no-store popup resources for an exact HTTPS Pages origin", async () => {
    expect(() =>
      createCommentHelperHandler({ pagesOrigin: "https://maps.example/path" })
    ).toThrow();
    expect(() => createCommentHelperHandler({ pagesOrigin: "http://maps.example" })).toThrow();
    const handler = createCommentHelperHandler({ pagesOrigin });
    const popup = await handler(new Request("https://helper.example/review/comment"));
    expect(popup.status).toBe(200);
    expect(popup.headers.get("cache-control")).toBe("no-store");
    expect(popup.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(await popup.text()).toContain('rel="noopener noreferrer"');
    const script = await handler(new Request("https://helper.example/review/comment-helper.js"));
    expect(await script.text()).toContain(`startCommentHelper(${JSON.stringify(pagesOrigin)})`);
    const complete = await handler(new Request("https://helper.example/auth/complete"));
    expect(complete.status).toBe(200);
    expect(await complete.text()).toContain("Return to the original review window");
    expect(
      (await handler(new Request("https://helper.example/review/comment?comment=secret"))).status
    ).toBe(404);
  });

  it("ignores untrusted messages, then posts once with the authenticated session and matching key", async () => {
    const fixture = clientFixture([
      Response.json({ authenticated: true, csrfToken: "x".repeat(32) }),
      Response.json({ status: "posted", commentId: 123 })
    ]);
    expect(fixture.opener.postMessage).toHaveBeenCalledWith(
      { type: "georef-helper-ready", version: 1 },
      pagesOrigin
    );
    message(fixture, draft, "https://attacker.example");
    message(fixture, draft, pagesOrigin, {});
    message(fixture, { ...draft, nonce: "bad" });
    expect(fixture.fetch).not.toHaveBeenCalled();
    message(fixture);
    expect(fixture.nodes.preview.value).toBe(draft.comment);
    expect(fixture.nodes.resume.hidden).toBe(false);
    expect(fixture.fetch).not.toHaveBeenCalled();
    fixture.events["resume:click"]();
    await vi.waitFor(() => expect(fixture.fetch).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(fixture.opener.postMessage).toHaveBeenCalledTimes(2));
    const [url, request] = fixture.fetch.mock.calls[1];
    expect(url).toBe("/v1/issue-review-comments");
    expect(request.headers["Idempotency-Key"]).toBe(nonce);
    expect(JSON.parse(request.body)).toEqual({
      mapId: draft.mapId,
      issueNumber: 42,
      comment: draft.comment,
      expiresAt: draft.expiresAt
    });
    expect(fixture.opener.postMessage.mock.calls[1][0]).toEqual({
      type: "georef-comment-result",
      version: 1,
      nonce,
      status: "posted"
    });
    message(fixture);
    expect(fixture.fetch).toHaveBeenCalledTimes(2);
  });

  it("retains the draft only in memory while the user signs in, then continues", async () => {
    const fixture = clientFixture([
      new Response(null, { status: 401 }),
      Response.json({ authenticated: true, csrfToken: "x".repeat(32) }),
      Response.json({ status: "posted", commentId: 123 })
    ]);
    message(fixture);
    fixture.events["resume:click"]();
    await vi.waitFor(() => expect(fixture.nodes["sign-in"].hidden).toBe(false));
    expect(fixture.nodes["sign-in"].hidden).toBe(false);
    expect(fixture.nodes.preview.value).toBe(draft.comment);
    fixture.events["resume:click"]();
    await vi.waitFor(() => expect(fixture.opener.postMessage).toHaveBeenCalledTimes(2));
    expect(fixture.fetch).toHaveBeenCalledTimes(3);
    expect(fixture.opener.postMessage.mock.calls[1][0].status).toBe("posted");
  });

  it("refuses to post from an expired sign-in window", async () => {
    const fixture = clientFixture([new Response(null, { status: 401 })]);
    message(fixture);
    fixture.events["resume:click"]();
    await vi.waitFor(() => expect(fixture.nodes["sign-in"].hidden).toBe(false));
    fixture.advance(240001);
    fixture.events["resume:click"]();
    await vi.waitFor(() => expect(fixture.opener.postMessage).toHaveBeenCalledTimes(2));
    expect(fixture.opener.postMessage.mock.calls[1][0].status).toBe("rejected");
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
  });

  it("never retries a failed or uncertain POST", async () => {
    for (const [failure, expected] of [
      [new Response(null, { status: 403 }), "unknown"],
      [new Error("offline"), "unknown"],
      [Response.json({ error: "outcome_unknown" }, { status: 503 }), "unknown"]
    ]) {
      const fixture = clientFixture([
        Response.json({ authenticated: true, csrfToken: "x".repeat(32) }),
        failure
      ]);
      message(fixture);
      fixture.events["resume:click"]();
      await vi.waitFor(() => expect(fixture.opener.postMessage).toHaveBeenCalledTimes(2));
      expect(fixture.opener.postMessage.mock.calls[1][0].status).toBe(expected);
      fixture.events["resume:click"]();
      expect(fixture.fetch).toHaveBeenCalledTimes(2);
    }
  });
});
