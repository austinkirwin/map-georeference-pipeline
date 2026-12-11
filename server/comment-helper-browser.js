/* global AbortSignal, document, fetch, window */

// This script runs only in a first-party helper window, not on GitHub Pages.
// The host appends a call with its exact configured Pages origin. A draft is
// kept only in this window's memory and is never put into a URL or storage.
// The serving handler appends the invocation with trusted server configuration.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function startCommentHelper(pagesOrigin) {
  const status = document.getElementById("status");
  const summary = document.getElementById("summary");
  const preview = document.getElementById("preview");
  const signIn = document.getElementById("sign-in");
  const resume = document.getElementById("resume");
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[a-f0-9]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const MAP_ID = /^[a-z0-9][a-z0-9-]{1,80}$/;
  // The opener expires after five minutes; stop before then so a stale
  // sign-in window cannot later post alongside a new attempt.
  const DRAFT_LIFETIME_MS = 4 * 60 * 1000;
  let draft;
  let expiresAt = 0;
  let busy = false;
  let attempted = false;
  let finished = false;

  function exact(value, names) {
    return (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).sort().join(",") === [...names].sort().join(",")
    );
  }

  function finish(result, message) {
    if (finished) return;
    finished = true;
    status.textContent = message;
    signIn.hidden = true;
    resume.hidden = true;
    if (draft && window.opener) {
      window.opener.postMessage(
        {
          type: "georef-comment-result",
          version: 1,
          nonce: draft.nonce,
          status: result
        },
        pagesOrigin
      );
    }
  }

  async function submit() {
    if (!draft || busy || attempted || finished) return;
    if (Date.now() >= expiresAt) {
      finish("rejected", "This review request expired. Start again from the review page.");
      return;
    }
    busy = true;
    resume.disabled = true;
    status.textContent = "Checking your GitHub sign-in…";
    try {
      const sessionResponse = await fetch("/v1/session", {
        credentials: "same-origin",
        cache: "no-store",
        signal: AbortSignal.timeout(15000)
      });
      if (sessionResponse.status === 401) {
        status.textContent =
          "Sign in to GitHub in the new tab, then return here and select Continue and post comment.";
        signIn.hidden = false;
        resume.hidden = false;
        resume.textContent = "Continue and post comment";
        return;
      }
      if (!sessionResponse.ok) {
        finish("rejected", "The sign-in service is unavailable. No comment was submitted.");
        return;
      }
      const session = await sessionResponse.json();
      if (
        !session ||
        session.authenticated !== true ||
        typeof session.csrfToken !== "string" ||
        !/^[\x21-\x7e]{16,512}$/.test(session.csrfToken)
      ) {
        finish(
          "rejected",
          "The sign-in service returned an invalid response. No comment was submitted."
        );
        return;
      }
      if (Date.now() >= expiresAt) {
        finish("rejected", "This review request expired. Start again from the review page.");
        return;
      }
      signIn.hidden = true;
      resume.hidden = true;
      status.textContent = "Posting your review comment…";
      // Once the request is attempted, any uncertain response must be checked
      // on GitHub. Never resend it automatically.
      attempted = true;
      let response;
      try {
        response = await fetch("/v1/issue-review-comments", {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": session.csrfToken,
            "Idempotency-Key": draft.nonce
          },
          body: JSON.stringify({
            mapId: draft.mapId,
            issueNumber: draft.issueNumber,
            comment: draft.comment,
            expiresAt
          }),
          signal: AbortSignal.timeout(30000)
        });
      } catch {
        finish("unknown", "The result is uncertain. Check the Issue before trying again.");
        return;
      }
      try {
        const result = await response.json();
        if (
          response.status === 200 &&
          result?.status === "posted" &&
          Number.isSafeInteger(result.commentId) &&
          result.commentId > 0
        ) {
          finish("posted", "Your review comment was posted. You can close this window.");
        } else {
          finish("unknown", "The result is uncertain. Check the Issue before trying again.");
        }
      } catch {
        finish("unknown", "The result is uncertain. Check the Issue before trying again.");
      }
    } catch {
      finish(
        attempted ? "unknown" : "rejected",
        attempted
          ? "The result is uncertain. Check the Issue before trying again."
          : "The sign-in service is unavailable. No comment was submitted."
      );
    } finally {
      busy = false;
      resume.disabled = false;
    }
  }

  window.addEventListener("message", (event) => {
    if (event.origin !== pagesOrigin || event.source !== window.opener || draft || finished) return;
    const value = event.data;
    if (
      !exact(value, [
        "type",
        "version",
        "nonce",
        "expiresAt",
        "mapId",
        "issueNumber",
        "reviewRound",
        "comment"
      ]) ||
      value.type !== "georef-submit-comment" ||
      value.version !== 1 ||
      typeof value.nonce !== "string" ||
      !UUID.test(value.nonce) ||
      !Number.isSafeInteger(value.expiresAt) ||
      value.expiresAt > Date.now() + DRAFT_LIFETIME_MS ||
      typeof value.mapId !== "string" ||
      !MAP_ID.test(value.mapId) ||
      !Number.isSafeInteger(value.issueNumber) ||
      value.issueNumber < 1 ||
      !Number.isSafeInteger(value.reviewRound) ||
      value.reviewRound < 1 ||
      value.reviewRound > 9999 ||
      typeof value.comment !== "string" ||
      value.comment.length > 16000 ||
      !value.comment.startsWith(
        `<!-- georef-control-points:map=${value.mapId};issue=${value.issueNumber} -->\n`
      )
    )
      return;
    draft = {
      nonce: value.nonce,
      mapId: value.mapId,
      issueNumber: value.issueNumber,
      reviewRound: value.reviewRound,
      comment: value.comment
    };
    expiresAt = value.expiresAt;
    summary.textContent = `Map: ${draft.mapId} · Issue: #${draft.issueNumber} · Review round: ${draft.reviewRound}`;
    preview.value = draft.comment;
    preview.hidden = false;
    status.textContent = "Review the Issue and comment below, then select Post comment.";
    resume.textContent = "Post comment";
    resume.hidden = false;
  });
  resume.addEventListener("click", () => void submit());
  if (!window.opener) {
    status.textContent = "Open this window from the review page to submit a comment.";
    return;
  }
  window.opener.postMessage({ type: "georef-helper-ready", version: 1 }, pagesOrigin);
}
