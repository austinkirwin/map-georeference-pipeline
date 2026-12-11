/* global Response */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { Buffer } from "node:buffer";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { once } from "node:events";
import { Readable, Writable } from "node:stream";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createRenderHandler, renderPort } from "../server/render-host.mjs";
import { createAuthRouter } from "../server/auth-router.mjs";
import { createGitHubAuth } from "../server/github-auth.mjs";

const temporaryRoot = mkdtempSync(join(tmpdir(), "render-host-test-"));
const dist = join(temporaryRoot, "dist");
mkdirSync(join(dist, "assets"), { recursive: true });
writeFileSync(join(dist, "index.html"), "<main>Picker</main>");
writeFileSync(join(dist, "assets", "app.js"), "export {};");
writeFileSync(join(temporaryRoot, "private.txt"), "private-data");

afterAll(() => {
  // Delete only the fixture directory created by this test.
  if (!resolve(temporaryRoot).startsWith(resolve(tmpdir()) + sep + "render-host-test-")) {
    throw new Error("Unexpected temporary path.");
  }
  rmSync(temporaryRoot, { recursive: true, force: true });
});

class TestResponse extends Writable {
  statusCode = 200;
  headers = {};
  chunks = [];
  headersSent = false;
  _write(chunk, _encoding, callback) {
    this.chunks.push(chunk);
    callback();
  }
  setHeader(name, value) {
    this.headers[name.toLowerCase()] = value;
  }
  writeHead(status, headers = {}) {
    this.statusCode = status;
    for (const [name, value] of Object.entries(headers)) this.setHeader(name, value);
    this.headersSent = true;
    return this;
  }
}

async function invoke(handler, { url = "/", method = "GET", headers = {}, body = "" } = {}) {
  const request = Readable.from(body ? [Buffer.from(body)] : []);
  request.url = url;
  request.method = method;
  request.headers = headers;
  const response = new TestResponse();
  const finished = once(response, "finish");
  await handler(request, response);
  await finished;
  return {
    status: response.statusCode,
    headers: response.headers,
    body: Buffer.concat(response.chunks).toString()
  };
}

describe("Render web host", () => {
  it("serves the built picker and its assets while reporting liveness", async () => {
    const handler = createRenderHandler({ distDir: dist });
    expect(await invoke(handler)).toMatchObject({ status: 200, body: "<main>Picker</main>" });
    expect(await invoke(handler, { url: "/assets/app.js" })).toMatchObject({
      status: 200,
      headers: { "content-type": "text/javascript; charset=utf-8" },
      body: "export {};"
    });
    expect(await invoke(handler, { url: "/healthz" })).toMatchObject({ status: 200, body: "ok\n" });
    expect(await invoke(handler, { url: "/healthz", method: "HEAD" })).toMatchObject({
      status: 200,
      body: ""
    });
  });

  it("fails closed on review routes while real service integrations are absent", async () => {
    const handler = createRenderHandler({ distDir: dist });
    for (const url of ["/v1", "/v1/session", "/v1/review-submissions"]) {
      expect(await invoke(handler, { url, method: "POST" })).toMatchObject({
        status: 503,
        body: JSON.stringify({ error: "review_service_not_configured" })
      });
    }
    expect(
      await invoke(handler, { url: "/auth/callback", headers: { accept: "text/html" } })
    ).toMatchObject({
      status: 503,
      body: JSON.stringify({ error: "authentication_not_configured" })
    });
    expect(await invoke(handler, { url: "/login", method: "POST" })).toMatchObject({ status: 405 });
  });

  it("denies traversal and never converts missing assets into the SPA", async () => {
    const handler = createRenderHandler({ distDir: dist });
    for (const url of [
      "/../private.txt",
      "/%2e%2e/private.txt",
      "/%5c..%5cprivate.txt",
      "/.env",
      "//other.example/a",
      "/%00"
    ]) {
      const response = await invoke(handler, { url, headers: { accept: "text/html" } });
      expect(response.status).toBe(400);
      expect(response.body).not.toContain("private-data");
    }
    expect(
      await invoke(handler, { url: "/assets/missing.js", headers: { accept: "text/html" } })
    ).toMatchObject({ status: 404 });
    expect(
      await invoke(handler, { url: "/review/session", headers: { accept: "text/html" } })
    ).toMatchObject({ status: 200, body: "<main>Picker</main>" });
  });

  it("uses a server-configured origin for an explicitly injected API handler", async () => {
    const reviewHandler = vi.fn(async (request) =>
      Response.json({ origin: new URL(request.url).origin, body: await request.text() })
    );
    expect(() =>
      createRenderHandler({ distDir: dist, reviewHandler, origin: "https://trusted.example/path" })
    ).toThrow();
    const handler = createRenderHandler({
      distDir: dist,
      reviewHandler,
      origin: "https://trusted.example"
    });
    const result = await invoke(handler, {
      url: "/v1/review-submissions",
      method: "POST",
      headers: { host: "attacker.example", "content-type": "application/json" },
      body: '{"example":1}'
    });
    expect(result.status).toBe(200);
    expect(JSON.parse(result.body)).toEqual({
      origin: "https://trusted.example",
      body: '{"example":1}'
    });
  });

  it("dispatches authentication only when an explicit handler and trusted origin exist", async () => {
    const authHandler = vi.fn(
      async () =>
        new Response(null, {
          status: 302,
          headers: {
            Location: "https://github.com/login/oauth/authorize",
            "Set-Cookie": "__Host-review_oauth=example; Path=/; Secure; HttpOnly"
          }
        })
    );
    expect(() => createRenderHandler({ distDir: dist, authHandler })).toThrow();
    const handler = createRenderHandler({
      distDir: dist,
      authHandler,
      origin: "https://trusted.example"
    });
    const result = await invoke(handler, {
      url: "/auth/login",
      headers: { host: "attacker.example" }
    });
    expect(result.status).toBe(302);
    expect(result.headers.location).toBe("https://github.com/login/oauth/authorize");
    expect(result.headers["set-cookie"]).toEqual([
      "__Host-review_oauth=example; Path=/; Secure; HttpOnly"
    ]);
    expect(authHandler.mock.calls[0][0].url).toBe("https://trusted.example/auth/login");
    expect(await invoke(handler, { url: "/v1/session" })).toMatchObject({ status: 503 });
  });

  it("only exposes the comment helper when explicitly injected", async () => {
    const helperHandler = vi.fn(async (request) => Response.json({ url: request.url }));
    expect(() => createRenderHandler({ distDir: dist, helperHandler })).toThrow();
    const unconfigured = createRenderHandler({ distDir: dist });
    expect(await invoke(unconfigured, { url: "/review/comment" })).toMatchObject({ status: 503 });
    const handler = createRenderHandler({
      distDir: dist,
      helperHandler,
      origin: "https://trusted.example"
    });
    const result = await invoke(handler, {
      url: "/review/comment",
      headers: { host: "attacker.example" }
    });
    expect(result.status).toBe(200);
    expect(JSON.parse(result.body)).toEqual({ url: "https://trusted.example/review/comment" });
    expect(helperHandler).toHaveBeenCalledTimes(1);
  });

  it("passes a simulated sign-in through the host without exposing the GitHub token", async () => {
    const states = new Map();
    const sessions = new Map();
    const store = {
      async putOAuth(key, value) {
        states.set(key, value);
      },
      async consumeOAuth(key) {
        const value = states.get(key);
        states.delete(key);
        return value;
      },
      async putSession(key, value) {
        sessions.set(key, value);
      },
      async getSession(key) {
        return sessions.get(key);
      },
      async deleteSession(key) {
        sessions.delete(key);
      }
    };
    const auth = createGitHubAuth({
      origin: "https://trusted.example",
      clientId: "client",
      clientSecret: "secret",
      store,
      fetchImplementation: vi.fn(async (url) =>
        url === "https://github.com/login/oauth/access_token"
          ? Response.json({ access_token: "ghu_private", token_type: "bearer", expires_in: 3600 })
          : Response.json({ id: 42 })
      )
    });
    const handler = createRenderHandler({
      distDir: dist,
      origin: "https://trusted.example",
      authHandler: createAuthRouter(auth),
      reviewHandler: async (request) => Response.json((await auth.authenticate(request)) ?? {})
    });
    const login = await invoke(handler, { url: "/auth/login" });
    const state = new URL(login.headers.location).searchParams.get("state");
    const stateCookie = login.headers["set-cookie"][0].split(";")[0];
    const callback = await invoke(handler, {
      url: `/auth/callback?state=${state}&code=fake`,
      headers: { cookie: stateCookie, host: "attacker.example" }
    });
    expect(callback.status).toBe(303);
    const sessionCookie = callback.headers["set-cookie"]
      .find((value) => value.startsWith("__Host-review_session="))
      .split(";")[0];
    const session = await invoke(handler, {
      url: "/v1/session",
      headers: { cookie: sessionCookie }
    });
    expect(JSON.parse(session.body)).toMatchObject({ actorId: "42" });
    expect(JSON.stringify([login, callback, session])).not.toContain("ghu_private");
  });

  it("validates Render's configured port", () => {
    expect(renderPort("10000")).toBe(10000);
    for (const port of ["0", "65536", "-1", "bad"]) expect(() => renderPort(port)).toThrow();
  });
});
