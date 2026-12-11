/* global Headers, Response, URL */
import { createGitHubAuth } from "./github-auth.mjs";
import { createAuthRouter } from "./auth-router.mjs";
import { createReviewApi } from "./review-api.mjs";
import { createGitHubCommentPublisher } from "./github-comment-publisher.mjs";
import { createGithubReviewAuthorizer } from "../scripts/github-review-authorizer.mjs";

const MAP_ID = /^[a-z0-9][a-z0-9-]{1,80}$/;

/**
 * Resolve only operator-configured Issue-to-map bindings. Issue bodies and
 * browser requests are not authoritative. Operators must verify and update
 * this mapping through their trusted deployment configuration.
 */
export function createConfiguredIssueResolver(repository, bindings) {
  if (
    typeof repository !== "string" ||
    !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9_.-]{1,100}$/.test(repository) ||
    /^\.+$/.test(repository.split("/")[1]) ||
    !bindings ||
    typeof bindings !== "object" ||
    Array.isArray(bindings) ||
    Object.keys(bindings).length > 5000
  )
    throw new Error("Trusted Issue bindings are not configured.");
  const entries = Object.entries(bindings);
  if (
    entries.some(
      ([number, map]) =>
        !/^[1-9][0-9]{0,14}$/.test(number) ||
        !Number.isSafeInteger(Number(number)) ||
        typeof map !== "string" ||
        !MAP_ID.test(map)
    )
  )
    throw new Error("Trusted Issue bindings are invalid.");
  const mapByIssue = new Map(entries.map(([number, map]) => [Number(number), map]));
  return async ({ repository: target, issueNumber }) =>
    typeof target === "string" &&
    target.toLowerCase() === repository.toLowerCase() &&
    Number.isSafeInteger(issueNumber) &&
    issueNumber > 0
      ? mapByIssue.get(issueNumber)
      : undefined;
}

/**
 * Compose server-side, request-bound OAuth and comment handlers. These
 * handlers are not mounted by this function. The host must use HTTPS, enforce
 * admission/rate limits, supply private durable stores and a trusted binding
 * registry, and never send GitHub credentials or journal records to the page.
 */
export function createCommentService({
  origin,
  repository,
  clientId,
  clientSecret,
  sessionStore,
  commentJournal,
  issueBindings,
  fetchImplementation = globalThis.fetch,
  now = Date.now
}) {
  if (
    !commentJournal ||
    typeof commentJournal.claim !== "function" ||
    typeof commentJournal.record !== "function"
  )
    throw new Error("A private durable comment journal is required.");
  const resolveIssueBinding = createConfiguredIssueResolver(repository, issueBindings);
  const auth = createGitHubAuth({
    origin,
    clientId,
    clientSecret,
    store: sessionStore,
    fetchImplementation,
    now
  });
  const reviewHandler = createReviewApi({
    allowedOrigin: origin,
    authenticate: auth.authenticate,
    now,
    createRequestAdapters: ({ request, actorId }) => {
      // Bind token access to this request; never cache credentials by actor.
      const userToken = () => auth.userTokenForRequest(request);
      const authorize = createGithubReviewAuthorizer({
        repository,
        getUserToken: (id) => (id === actorId ? userToken() : undefined),
        resolveIssueBinding,
        requireOpen: true,
        fetchImplementation
      });
      return {
        issueCommentPublisher: createGitHubCommentPublisher({
          repository,
          authorize,
          userToken,
          journal: commentJournal,
          fetchImplementation,
          now
        })
      };
    }
  });
  const routeAuth = createAuthRouter(auth);
  const authHandler = async (request) => {
    const response = await routeAuth(request);
    if (new URL(request.url).pathname === "/auth/callback" && response.status === 303) {
      // This service signs in from a separate tab. The original popup keeps
      // its draft in memory; give the sign-in tab a clear completion page.
      const headers = new Headers(response.headers);
      headers.set("Location", new URL("/auth/complete", origin).href);
      return new Response(null, { status: 303, headers });
    }
    return response;
  };
  return { authHandler, reviewHandler };
}
