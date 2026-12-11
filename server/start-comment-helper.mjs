import { Buffer } from "node:buffer";
import { createServer } from "node:http";
import { resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { openCommentHelperApp } from "./comment-helper-app.mjs";
import { renderPort } from "./render-host.mjs";

/** Server configuration contains credentials and must never be sent to Pages. */
export function readCommentHelperConfig(environment) {
  const keyText = environment.COMMENT_HELPER_SESSION_KEY;
  if (typeof keyText !== "string" || !/^[A-Za-z0-9+/]{43}=$/.test(keyText))
    throw new Error("A base64-encoded 32-byte session key is required.");
  const sessionKey = Buffer.from(keyText, "base64");
  if (sessionKey.length !== 32 || sessionKey.toString("base64") !== keyText)
    throw new Error("A base64-encoded 32-byte session key is required.");
  let issueBindings;
  try {
    if (
      typeof environment.COMMENT_HELPER_ISSUE_BINDINGS !== "string" ||
      environment.COMMENT_HELPER_ISSUE_BINDINGS.length > 512 * 1024
    )
      throw new Error();
    issueBindings = JSON.parse(environment.COMMENT_HELPER_ISSUE_BINDINGS);
  } catch {
    throw new Error("Trusted Issue bindings are required.");
  }
  return {
    helperOrigin: environment.COMMENT_HELPER_ORIGIN,
    pagesOrigin: environment.COMMENT_HELPER_PAGES_ORIGIN,
    repository: environment.COMMENT_HELPER_REPOSITORY,
    clientId: environment.COMMENT_HELPER_GITHUB_CLIENT_ID,
    clientSecret: environment.COMMENT_HELPER_GITHUB_CLIENT_SECRET,
    storageDir: environment.COMMENT_HELPER_STORAGE_DIR,
    issueBindings,
    sessionKey,
    distDir: resolve(fileURLToPath(new URL("../dist/", import.meta.url)))
  };
}

/** A conservative per-process limit; public hosts also need network-level protection. */
export function createAdmissionLimit({ limit = 120, windowMs = 60000, now = Date.now } = {}) {
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    !Number.isSafeInteger(windowMs) ||
    windowMs < 1 ||
    typeof now !== "function"
  )
    throw new Error("Invalid admission limit.");
  let start = now();
  let count = 0;
  return () => {
    const current = now();
    if (!Number.isFinite(current)) return false;
    if (current < start || current - start >= windowMs) {
      start = current;
      count = 0;
    }
    if (count >= limit) return false;
    count += 1;
    return true;
  };
}

async function start() {
  const app = await openCommentHelperApp(readCommentHelperConfig(process.env));
  const admit = createAdmissionLimit();
  const server = createServer((request, response) => {
    const path = (request.url ?? "").split("?", 1)[0];
    if (
      (path === "/auth" ||
        path.startsWith("/auth/") ||
        path === "/v1" ||
        path.startsWith("/v1/")) &&
      !admit()
    ) {
      response.writeHead(429, {
        "Cache-Control": "no-store",
        "Content-Type": "text/plain; charset=utf-8"
      });
      response.end("Too many requests. Try again later.\n");
      return;
    }
    void app.handler(request, response);
  });
  server.once("close", () => app.close());
  server.listen(renderPort(), "0.0.0.0");
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => server.close());
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  start().catch(() => {
    // Never log configuration or provider responses, which may contain secrets.
    process.stderr.write(
      "Comment helper could not start; check its private configuration and storage.\n"
    );
    process.exitCode = 1;
  });
}
