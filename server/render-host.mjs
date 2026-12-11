/* global Headers, Request */
import { createReadStream, realpathSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import process from "node:process";
import { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL, URL } from "node:url";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2"
};

function json(response, status, body) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(JSON.stringify(body));
}

function inside(root, file) {
  const path = relative(root, file);
  return path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path);
}

function publicOrigin(value) {
  const url = new URL(value);
  if (
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error("A trusted public origin is required for the review API.");
  return url.origin;
}

/**
 * Serve only the built public frontend. A review API may be injected by a
 * future host that supplies verified authentication and durable adapters.
 * With no integration configured, every /v1 route fails closed with 503.
 * A healthy process is not evidence that review submission is available.
 */
export function createRenderHandler({
  distDir,
  reviewHandler,
  authHandler,
  helperHandler,
  origin
} = {}) {
  if (!isAbsolute(distDir ?? "")) throw new Error("An absolute frontend directory is required.");
  if (
    (reviewHandler !== undefined && typeof reviewHandler !== "function") ||
    (authHandler !== undefined && typeof authHandler !== "function") ||
    (helperHandler !== undefined && typeof helperHandler !== "function")
  )
    throw new Error("Invalid service handler.");
  const trustedOrigin =
    reviewHandler || authHandler || helperHandler ? publicOrigin(origin) : undefined;
  const root = realpathSync(distDir);

  return async function handleRequest(request, response) {
    try {
      const target = request.url ?? "";
      if (!target.startsWith("/") || target.startsWith("//") || target.includes("\\")) {
        json(response, 400, { error: "invalid_path" });
        return;
      }
      const rawPath = target.split("?", 1)[0];
      let pathname;
      try {
        pathname = decodeURIComponent(rawPath);
      } catch {
        json(response, 400, { error: "invalid_path" });
        return;
      }
      if (
        pathname.includes("\\") ||
        pathname.includes("\0") ||
        pathname.split("/").some((part) => part.startsWith(".")) ||
        pathname.startsWith("//")
      ) {
        json(response, 400, { error: "invalid_path" });
        return;
      }
      if (pathname === "/healthz") {
        if (!["GET", "HEAD"].includes(request.method)) {
          json(response, 405, { error: "method_not_allowed" });
          return;
        }
        response.writeHead(200, { "Cache-Control": "no-store", "Content-Type": "text/plain" });
        response.end(request.method === "HEAD" ? undefined : "ok\n");
        return;
      }
      const isAuthRoute = pathname === "/auth" || pathname.startsWith("/auth/");
      const isReviewRoute = pathname === "/v1" || pathname.startsWith("/v1/");
      const isHelperRoute =
        pathname === "/review/comment" ||
        pathname === "/review/comment-helper.js" ||
        pathname === "/auth/complete";
      if (isAuthRoute || isReviewRoute || isHelperRoute) {
        const handler = isHelperRoute ? helperHandler : isAuthRoute ? authHandler : reviewHandler;
        if (!handler) {
          json(response, 503, {
            error: isAuthRoute ? "authentication_not_configured" : "review_service_not_configured"
          });
          return;
        }
        // The origin is server-configured, never inferred from a Host or
        // X-Forwarded-* header controlled by the caller.
        const headers = new Headers();
        for (const [name, value] of Object.entries(request.headers)) {
          if (Array.isArray(value)) for (const item of value) headers.append(name, item);
          else if (value !== undefined) headers.set(name, value);
        }
        const hasBody = !["GET", "HEAD"].includes(request.method);
        const input = new Request(trustedOrigin + target, {
          method: request.method,
          headers,
          ...(hasBody ? { body: Readable.toWeb(request), duplex: "half" } : {})
        });
        const result = await handler(input);
        response.statusCode = result.status;
        for (const [name, value] of result.headers) {
          if (name !== "set-cookie") response.setHeader(name, value);
        }
        const cookies = result.headers.getSetCookie?.() ?? [];
        if (cookies.length) response.setHeader("Set-Cookie", cookies);
        if (!result.body || request.method === "HEAD") response.end();
        else
          Readable.fromWeb(result.body)
            .on("error", () => response.destroy())
            .pipe(response);
        return;
      }
      if (!["GET", "HEAD"].includes(request.method)) {
        json(response, 405, { error: "method_not_allowed" });
        return;
      }
      const requested = pathname === "/" ? "/index.html" : pathname;
      const candidate = resolve(root, "." + requested);
      if (!inside(root, candidate)) {
        json(response, 400, { error: "invalid_path" });
        return;
      }
      let actual;
      try {
        actual = await realpath(candidate);
        if (!inside(root, actual) || !(await stat(actual)).isFile()) throw new Error("not found");
      } catch {
        // SPA fallback is limited to extensionless navigation requests. A
        // missing asset or API route must never silently return HTML.
        if (extname(requested) || !(request.headers.accept ?? "").includes("text/html")) {
          json(response, 404, { error: "not_found" });
          return;
        }
        actual = await realpath(resolve(root, "index.html"));
        if (!inside(root, actual) || !(await stat(actual)).isFile()) throw new Error("not found");
      }
      response.writeHead(200, {
        "Content-Type": MIME_TYPES[extname(actual).toLowerCase()] ?? "application/octet-stream",
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff"
      });
      if (request.method === "HEAD") response.end();
      else
        createReadStream(actual)
          .on("error", () => response.destroy())
          .pipe(response);
    } catch {
      if (!response.headersSent) json(response, 503, { error: "service_unavailable" });
      else response.destroy();
    }
  };
}

export function renderPort(raw = process.env.PORT ?? "10000") {
  if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 65535) {
    throw new Error("PORT must be an integer from 1 to 65535.");
  }
  return Number(raw);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dist = resolve(fileURLToPath(new URL("../dist/", import.meta.url)));
  const handler = createRenderHandler({ distDir: dist });
  const server = createServer((request, response) => void handler(request, response));
  server.listen(renderPort(), "0.0.0.0");
}
