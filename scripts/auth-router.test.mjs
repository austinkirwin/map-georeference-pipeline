/* global Request, Response */
import { describe, expect, it, vi } from "vitest";
import { createAuthRouter } from "../server/auth-router.mjs";

describe("authentication router", () => {
  it("routes only defined endpoints to an explicitly configured provider", async () => {
    const provider = {
      beginLogin: vi.fn(async () => new Response(null, { status: 302 })),
      finishLogin: vi.fn(async () => new Response(null, { status: 303 })),
      logout: vi.fn(async () => new Response(null, { status: 204 }))
    };
    expect(() => createAuthRouter({})).toThrow();
    const route = createAuthRouter(provider);
    expect((await route(new Request("https://review.example/auth/login"))).status).toBe(302);
    expect(
      (await route(new Request("https://review.example/auth/callback?code=example"))).status
    ).toBe(303);
    expect(
      (await route(new Request("https://review.example/auth/logout", { method: "POST" }))).status
    ).toBe(204);
    expect((await route(new Request("https://review.example/auth/other"))).status).toBe(404);
    expect(provider.beginLogin).toHaveBeenCalledTimes(1);
    expect(provider.finishLogin).toHaveBeenCalledTimes(1);
    expect(provider.logout).toHaveBeenCalledTimes(1);
  });
});
