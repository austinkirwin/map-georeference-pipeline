/* global AbortSignal, Headers, Response, URL, URLSearchParams, fetch */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";

const STATE_COOKIE = "__Host-review_oauth";
const SESSION_COOKIE = "__Host-review_session";
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const LOGIN_TTL = 10 * 60 * 1000;
const MAX_SESSION_TTL = 8 * 60 * 60 * 1000;
const MAX_RESPONSE_BYTES = 64 * 1024;

// Only picker context is carried through OAuth. Arbitrary return URLs would
// create an open redirect; local file data is never stored in this state.
function pickerReturnPath(params) {
  const allowed = new Set(["map", "issue", "revision"]);
  for (const key of params.keys()) {
    if (!allowed.has(key) || params.getAll(key).length !== 1) return undefined;
  }
  const map = params.get("map");
  const issue = params.get("issue");
  const revision = params.get("revision");
  if (
    (map !== null && !/^[a-z0-9][a-z0-9-]{1,80}$/.test(map)) ||
    (issue !== null &&
      (!/^[1-9][0-9]{0,14}$/.test(issue) || !Number.isSafeInteger(Number(issue)))) ||
    (revision !== null && !/^[a-f0-9]{64}$/.test(revision)) ||
    (!map && (issue || revision))
  )
    return undefined;
  const result = new URLSearchParams();
  if (map) result.set("map", map);
  if (issue) result.set("issue", issue);
  if (revision) result.set("revision", revision);
  return result.size ? `/?${result.toString()}` : "/";
}

function verifyReturnPath(value, root) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//"))
    return undefined;
  try {
    const url = new URL(value, root);
    if (url.origin !== root || url.pathname !== "/" || url.hash) return undefined;
    const canonical = pickerReturnPath(url.searchParams);
    return canonical === value ? canonical : undefined;
  } catch {
    return undefined;
  }
}

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

function opaque() {
  return randomBytes(32).toString("base64url");
}

function same(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

function cookieValue(header, name) {
  if (typeof header !== "string" || header.length > 8192) return undefined;
  const values = header.split(";").map((part) => part.trim());
  const matches = values.filter((part) => part.startsWith(name + "="));
  if (matches.length !== 1) return undefined;
  const value = matches[0].slice(name.length + 1);
  return TOKEN_PATTERN.test(value) ? value : undefined;
}

function cookie(name, value, maxAge) {
  return `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

function response(status, body, extra = {}) {
  return new Response(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      ...extra
    }
  });
}

async function boundedJson(result) {
  if (!result?.ok || !result.body) throw new Error("GitHub request failed.");
  const reader = result.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) throw new Error("GitHub response is too large.");
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/**
 * Server-only GitHub App OAuth primitives. These are not mounted by default.
 * The injected store MUST use private, durable, encrypted server-side storage,
 * atomically consume each OAuth state once, enforce expiry, and avoid logging
 * verifier/session/token values. No in-memory production fallback is supplied.
 * HTTPS origin and exact /auth/callback URL must be registered with GitHub.
 * An active session identifies a user; it does not authorize any Issue action.
 * Callers must enforce repository and Issue permissions for every operation.
 */
export function createGitHubAuth({
  origin,
  clientId,
  clientSecret,
  store,
  fetchImplementation = fetch,
  now = Date.now
}) {
  let root;
  try {
    const parsed = new URL(origin);
    if (
      parsed.protocol !== "https:" ||
      parsed.username ||
      parsed.password ||
      parsed.pathname !== "/" ||
      parsed.search ||
      parsed.hash
    )
      throw new Error();
    root = parsed.origin;
  } catch {
    throw new Error("An exact HTTPS origin is required.");
  }
  if (
    typeof clientId !== "string" ||
    !/^[A-Za-z0-9_]{1,128}$/.test(clientId) ||
    typeof clientSecret !== "string" ||
    !/^[A-Za-z0-9_-]{1,512}$/.test(clientSecret) ||
    typeof fetchImplementation !== "function" ||
    typeof now !== "function" ||
    !store ||
    ["putOAuth", "consumeOAuth", "putSession", "getSession", "deleteSession"].some(
      (name) => typeof store[name] !== "function"
    )
  ) {
    throw new Error("GitHub authentication is not configured.");
  }
  const callback = root + "/auth/callback";

  async function beginLogin(request) {
    const url = new URL(request.url);
    if (request.method !== "GET" || url.origin !== root || url.pathname !== "/auth/login")
      return response(400, "Invalid request.");
    const returnPath = pickerReturnPath(url.searchParams);
    if (!returnPath) return response(400, "Invalid review context.");
    const state = opaque();
    const verifier = opaque();
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    try {
      await store.putOAuth(digest(state), { verifier, returnPath, expiresAt: now() + LOGIN_TTL });
    } catch {
      return response(503, "Sign-in is unavailable.");
    }
    const destination = new URL("https://github.com/login/oauth/authorize");
    destination.searchParams.set("client_id", clientId);
    destination.searchParams.set("redirect_uri", callback);
    destination.searchParams.set("state", state);
    destination.searchParams.set("code_challenge", challenge);
    destination.searchParams.set("code_challenge_method", "S256");
    return response(302, null, {
      Location: destination.href,
      "Set-Cookie": cookie(STATE_COOKIE, state, LOGIN_TTL / 1000)
    });
  }

  async function finishLogin(request) {
    const url = new URL(request.url);
    const states = url.searchParams.getAll("state");
    const codes = url.searchParams.getAll("code");
    const stateCookie = cookieValue(request.headers.get("cookie"), STATE_COOKIE);
    const fail = (status, message) =>
      response(status, message, { "Set-Cookie": cookie(STATE_COOKIE, "", 0) });
    if (
      request.method !== "GET" ||
      url.origin !== root ||
      url.pathname !== "/auth/callback" ||
      states.length !== 1 ||
      !TOKEN_PATTERN.test(states[0]) ||
      !same(states[0], stateCookie) ||
      codes.length !== 1 ||
      !/^[A-Za-z0-9_-]{1,256}$/.test(codes[0])
    )
      return fail(400, "Invalid sign-in response.");
    let pending;
    try {
      pending = await store.consumeOAuth(digest(states[0]));
    } catch {
      return fail(503, "Sign-in is unavailable.");
    }
    if (
      !pending ||
      !TOKEN_PATTERN.test(pending.verifier) ||
      !Number.isSafeInteger(pending.expiresAt) ||
      pending.expiresAt <= now() ||
      !verifyReturnPath(pending.returnPath, root)
    )
      return fail(400, "Sign-in expired or was already used.");
    try {
      const tokenResponse = await fetchImplementation(
        "https://github.com/login/oauth/access_token",
        {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(15000),
          headers: { Accept: "application/json", "Content-Type": "application/json" },
          body: JSON.stringify({
            client_id: clientId,
            client_secret: clientSecret,
            code: codes[0],
            redirect_uri: callback,
            code_verifier: pending.verifier
          })
        }
      );
      const tokenData = await boundedJson(tokenResponse);
      const token = tokenData?.access_token;
      if (
        typeof token !== "string" ||
        !/^[A-Za-z0-9_-]{1,512}$/.test(token) ||
        typeof tokenData.token_type !== "string" ||
        tokenData.token_type.toLowerCase() !== "bearer" ||
        (tokenData.expires_in !== undefined &&
          (!Number.isSafeInteger(tokenData.expires_in) || tokenData.expires_in < 1))
      )
        throw new Error();
      const userResponse = await fetchImplementation("https://api.github.com/user", {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": "2022-11-28"
        }
      });
      const user = await boundedJson(userResponse);
      if (!Number.isSafeInteger(user?.id) || user.id < 1) throw new Error();
      const sessionId = opaque();
      const csrfToken = opaque();
      const ttl = Math.min(
        MAX_SESSION_TTL,
        (tokenData.expires_in ?? MAX_SESSION_TTL / 1000) * 1000
      );
      await store.putSession(digest(sessionId), {
        actorId: String(user.id),
        csrfToken,
        accessToken: token,
        expiresAt: now() + ttl
      });
      const headers = new Headers({
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        Location: root + pending.returnPath
      });
      headers.append("Set-Cookie", cookie(STATE_COOKIE, "", 0));
      headers.append("Set-Cookie", cookie(SESSION_COOKIE, sessionId, Math.floor(ttl / 1000)));
      return new Response(null, { status: 303, headers });
    } catch {
      return fail(503, "Sign-in could not be completed.");
    }
  }

  async function sessionFor(request) {
    if (new URL(request.url).origin !== root) return undefined;
    const sessionId = cookieValue(request.headers.get("cookie"), SESSION_COOKIE);
    if (!sessionId) return undefined;
    let session;
    try {
      session = await store.getSession(digest(sessionId));
    } catch {
      return undefined;
    }
    if (
      !session ||
      !/^[1-9][0-9]{0,19}$/.test(session.actorId) ||
      !TOKEN_PATTERN.test(session.csrfToken) ||
      typeof session.accessToken !== "string" ||
      !/^[A-Za-z0-9_-]{1,512}$/.test(session.accessToken) ||
      !Number.isSafeInteger(session.expiresAt) ||
      session.expiresAt <= now()
    )
      return undefined;
    return session;
  }

  async function authenticate(request) {
    const session = await sessionFor(request);
    return session ? { actorId: session.actorId, csrfToken: session.csrfToken } : undefined;
  }

  // Only server-side authorized adapters may call this method. Bind it to the
  // current authenticated request; never return this value in an HTTP response.
  async function userTokenForRequest(request) {
    return (await sessionFor(request))?.accessToken;
  }

  async function logout(request) {
    const session = await sessionFor(request);
    if (
      request.method !== "POST" ||
      request.headers.get("origin") !== root ||
      !session ||
      !same(session.csrfToken, request.headers.get("x-csrf-token"))
    )
      return response(403, "Request denied.");
    const sessionId = cookieValue(request.headers.get("cookie"), SESSION_COOKIE);
    try {
      await store.deleteSession(digest(sessionId));
    } catch {
      return response(503, "Sign-out is unavailable.");
    }
    return response(204, null, { "Set-Cookie": cookie(SESSION_COOKIE, "", 0) });
  }

  return { beginLogin, finishLogin, authenticate, userTokenForRequest, logout };
}
