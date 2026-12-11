/* global Response, URL */
import { readFileSync } from "node:fs";

const clientSource = readFileSync(new URL("./comment-helper-browser.js", import.meta.url), "utf8");
const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Post map review</title></head><body><main>
<h1>Post map review</h1>
<p id="status" role="status">Waiting for the review page…</p>
<p id="summary"></p>
<p>The comment goes to the selected GitHub Issue. The map image is not included.</p>
<label for="preview">Comment preview</label>
<textarea id="preview" rows="20" cols="60" readonly hidden></textarea>
<p><a id="sign-in" href="/auth/login" target="_blank" rel="noopener noreferrer" hidden>Sign in to GitHub in a new tab</a></p>
<button id="resume" type="button" hidden>Post comment</button>
</main><script src="/review/comment-helper.js" defer></script></body></html>`;
const signedInHtml = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign-in finished</title></head><body><main>
<h1>Sign-in finished</h1><p>Return to the original review window to finish posting your comment.</p>
</main></body></html>`;

/** Serve a first-party popup only when explicitly mounted by a configured host.
 * This handler does not configure authentication, posting, or durable storage. */
export function createCommentHelperHandler({ pagesOrigin }) {
  let origin;
  try {
    const url = new URL(pagesOrigin);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    )
      throw new Error();
    origin = url.origin;
  } catch {
    throw new Error("An exact HTTPS Pages origin is required.");
  }
  return async (request) => {
    const url = new URL(request.url);
    const headers = {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy":
        "default-src 'none'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
    };
    if (request.method !== "GET" || url.search || url.hash)
      return new Response("Not found.", { status: 404, headers });
    if (url.pathname === "/review/comment")
      return new Response(html, {
        status: 200,
        headers: { ...headers, "Content-Type": "text/html; charset=utf-8" }
      });
    if (url.pathname === "/auth/complete")
      return new Response(signedInHtml, {
        status: 200,
        headers: { ...headers, "Content-Type": "text/html; charset=utf-8" }
      });
    if (url.pathname === "/review/comment-helper.js")
      return new Response(clientSource + `\nstartCommentHelper(${JSON.stringify(origin)});\n`, {
        status: 200,
        headers: { ...headers, "Content-Type": "text/javascript; charset=utf-8" }
      });
    return new Response("Not found.", { status: 404, headers });
  };
}
