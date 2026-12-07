/* global Response, URL */

/** Route only the OAuth endpoints implemented by a separately configured auth
 * provider. Tokens and session storage remain server-side. The host must use
 * its trusted configured origin and must not log callback query strings. */
export function createAuthRouter(auth) {
  if (
    !auth ||
    ["beginLogin", "finishLogin", "logout"].some((key) => typeof auth[key] !== "function")
  ) {
    throw new Error("Authentication provider is not configured.");
  }
  return async function routeAuth(request) {
    const pathname = new URL(request.url).pathname;
    if (pathname === "/auth/login") return auth.beginLogin(request);
    if (pathname === "/auth/callback") return auth.finishLogin(request);
    if (pathname === "/auth/logout") return auth.logout(request);
    return new Response("Not found.", {
      status: 404,
      headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }
    });
  };
}
