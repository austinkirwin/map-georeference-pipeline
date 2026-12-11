import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import { createAdmissionLimit, readCommentHelperConfig } from "../server/start-comment-helper.mjs";

describe("hosted comment helper configuration", () => {
  it("requires an exact binary session key and trusted binding configuration", () => {
    const sessionKey = Buffer.alloc(32, 7);
    const env = {
      COMMENT_HELPER_SESSION_KEY: sessionKey.toString("base64"),
      COMMENT_HELPER_ISSUE_BINDINGS: '{"2":"kentwood-map"}',
      COMMENT_HELPER_REPOSITORY: "owner/maps"
    };
    const result = readCommentHelperConfig(env);
    expect(result.sessionKey).toEqual(sessionKey);
    expect(result.issueBindings).toEqual({ 2: "kentwood-map" });
    expect(() => readCommentHelperConfig({ ...env, COMMENT_HELPER_SESSION_KEY: "bad" })).toThrow();
    expect(() =>
      readCommentHelperConfig({ ...env, COMMENT_HELPER_ISSUE_BINDINGS: "not-json" })
    ).toThrow();
  });

  it("limits admission per process and resets the interval", () => {
    let time = 1000;
    const admit = createAdmissionLimit({ limit: 2, windowMs: 100, now: () => time });
    expect(admit()).toBe(true);
    expect(admit()).toBe(true);
    expect(admit()).toBe(false);
    time += 100;
    expect(admit()).toBe(true);
  });
});
