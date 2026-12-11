import { Buffer } from "node:buffer";

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9_.-]{1,100}$/;
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const ACTOR_ID = /^[1-9][0-9]{0,19}$/;
const MAP_ID = /^[a-z0-9][a-z0-9-]{1,80}$/;
const MAX_RESPONSE_BYTES = 512 * 1024;
const REQUEST_TIMEOUT_MS = 10000;

function record(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Read-only GitHub authorization for the review service. All credentials stay
 * server-side. No endpoint in this module comments on or closes an Issue.
 *
 * getUserToken(actorId) must read the authenticated reviewer's own scoped
 * GitHub user token from server-side storage. It must not accept a browser-
 * supplied token or use an installation token in place of the user. The
 * resolveIssueBinding callback must use a server-controlled, audited mapping
 * of Issue numbers to map IDs. Issue bodies, titles and comments are
 * user-editable and are not authoritative bindings on their own.
 * For the same-Issue review-comment queue, set requireOpen: true so posts
 * cannot silently land on an Issue omitted by the open-Issue queue.
 *
 * GitHub does not generally support conditional PATCH, so a GET followed by
 * an Issue update is not an atomic compare-and-close. A production write
 * adapter needs its own durable operation journal and reconciliation, must
 * account for concurrent Issue changes, and must not blindly re-close an
 * Issue on replay. This module intentionally performs no update.
 */
export function createGithubReviewAuthorizer({
  repository,
  getUserToken,
  resolveIssueBinding,
  requireOpen = false,
  fetchImplementation = globalThis.fetch
}) {
  const parts = typeof repository === "string" ? repository.split("/") : [];
  if (
    parts.length !== 2 ||
    !OWNER.test(parts[0]) ||
    !REPO.test(parts[1]) ||
    /^\.+$/.test(parts[1]) ||
    typeof getUserToken !== "function" ||
    typeof resolveIssueBinding !== "function" ||
    typeof requireOpen !== "boolean" ||
    typeof fetchImplementation !== "function"
  ) {
    throw new Error("The GitHub review authorizer is not configured.");
  }
  const [owner, repo] = parts;
  const repoPath = `${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const repositoryUrl = `https://api.github.com/repos/${repoPath}`;

  async function getJson(path, token) {
    const response = await fetchImplementation(`https://api.github.com${path}`, {
      method: "GET",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28"
      },
      redirect: "error",
      signal: globalThis.AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    if (!response.ok) throw new Error("GitHub authorization could not be verified.");
    const declared = response.headers.get("content-length");
    if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_RESPONSE_BYTES)) {
      await response.body?.cancel();
      throw new Error("GitHub authorization could not be verified.");
    }
    if (!response.body) throw new Error("GitHub authorization could not be verified.");
    const reader = response.body.getReader();
    const chunks = [];
    let length = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > MAX_RESPONSE_BYTES) {
          await reader.cancel();
          throw new Error("GitHub authorization could not be verified.");
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      reader.releaseLock();
    }
    return JSON.parse(Buffer.concat(chunks, length).toString("utf8"));
  }

  return async function authorizeIssue({ actorId, repository: target, issueNumber, mapId }) {
    if (
      typeof actorId !== "string" ||
      !ACTOR_ID.test(actorId) ||
      typeof target !== "string" ||
      target.toLowerCase() !== repository.toLowerCase() ||
      !Number.isSafeInteger(issueNumber) ||
      issueNumber < 1 ||
      typeof mapId !== "string" ||
      !MAP_ID.test(mapId)
    ) {
      return { allowed: false, mapMatches: false };
    }

    try {
      const boundMapId = await resolveIssueBinding({ repository, issueNumber });
      if (boundMapId !== mapId) return { allowed: false, mapMatches: false };
      const token = await getUserToken(actorId);
      if (typeof token !== "string" || !token || /[\r\n]/.test(token)) {
        return { allowed: false, mapMatches: true };
      }
      const user = await getJson("/user", token);
      if (
        !record(user) ||
        !Number.isSafeInteger(user.id) ||
        String(user.id) !== actorId ||
        typeof user.login !== "string" ||
        !LOGIN.test(user.login)
      ) {
        return { allowed: false, mapMatches: true };
      }
      const issue = await getJson(`/repos/${repoPath}/issues/${issueNumber}`, token);
      if (
        !record(issue) ||
        issue.number !== issueNumber ||
        issue.pull_request !== undefined ||
        (requireOpen && issue.state !== "open") ||
        typeof issue.repository_url !== "string" ||
        issue.repository_url.toLowerCase() !== repositoryUrl.toLowerCase()
      ) {
        return { allowed: false, mapMatches: true };
      }
      const permission = await getJson(
        `/repos/${repoPath}/collaborators/${encodeURIComponent(user.login)}/permission`,
        token
      );
      // The API maps triage to legacy "read", so use role_name for triage.
      // Custom roles with write/admin legacy permission are also accepted.
      const allowed =
        record(permission) &&
        (["write", "admin"].includes(permission.permission) ||
          ["triage", "maintain", "write", "admin"].includes(permission.role_name));
      return { allowed, mapMatches: true };
    } catch {
      // Never include tokens, URLs containing credentials, or upstream bodies.
      return { allowed: false, mapMatches: false };
    }
  };
}
