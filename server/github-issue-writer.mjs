/* global URL, fetch, AbortSignal */
import { Buffer } from "node:buffer";

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const MAP = /^[a-z0-9][a-z0-9-]{1,80}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const API = "https://api.github.com";
const MAX_RESPONSE_BYTES = 128 * 1024;
const REQUEST_TIMEOUT_MS = 10000;

function validRepository(value) {
  return (
    typeof value === "string" &&
    REPO.test(value) &&
    value.split("/").every((part) => part !== "." && part !== "..")
  );
}

function validContext(value) {
  return (
    value &&
    typeof value === "object" &&
    typeof value.actorId === "string" &&
    value.actorId.trim().length > 0 &&
    value.actorId.length <= 256 &&
    validRepository(value.repository) &&
    typeof value.mapId === "string" &&
    MAP.test(value.mapId) &&
    Number.isSafeInteger(value.issueNumber) &&
    value.issueNumber > 0 &&
    Number.isSafeInteger(value.round) &&
    value.round > 0 &&
    value.round <= 9999 &&
    typeof value.submissionId === "string" &&
    DIGEST.test(value.submissionId)
  );
}

function pickerBase(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("A credential-free HTTPS picker URL is required.");
  }
  return url;
}

/**
 * Server-only Issue writer. Never expose this object, its credentials, or its
 * authorization adapters to the AI worker or browser. The host must supply:
 * - authorize(context): fresh authenticated user/repository/map authorization;
 * - userToken(context): server-side user token with minimum Issue permission,
 *   bound to this verified request/session, never a mutable actor-wide lookup;
 * - journal: durable atomic review journal with readOwned/claimClose/recordClose;
 * - revisionStore and revisionJournal: legacy constructor dependencies kept
 *   for compatibility; createRevisionIssue is retired and never uses them.
 * Construct an instance per verified request and bind its authorize and
 * userToken closures to that request's authenticated session. Neither
 * authorization nor persistence has an unsafe default. A claimed
 * operation with an uncertain outcome MUST NOT be automatically retried.
 * GitHub issue PATCH is not conditional: a concurrent human change between a
 * GET and PATCH cannot be ruled out. Operators must reconcile such cases.
 *
 * The supported manual review workflow publishes to the existing map Issue.
 */
export function createGitHubIssueWriter({
  repository,
  pickerUrl,
  authorize,
  userToken,
  journal,
  revisionStore,
  revisionJournal,
  fetchImplementation = fetch
}) {
  if (
    !validRepository(repository) ||
    typeof authorize !== "function" ||
    typeof userToken !== "function" ||
    !journal ||
    !["readOwned", "claimClose", "recordClose"].every(
      (key) => typeof journal[key] === "function"
    ) ||
    !revisionStore ||
    typeof revisionStore.getPublishable !== "function" ||
    !revisionJournal ||
    !["claim", "record"].every((key) => typeof revisionJournal[key] === "function") ||
    typeof fetchImplementation !== "function"
  )
    throw new Error("Issue writer adapters are not configured.");
  pickerBase(pickerUrl);
  const [owner, repo] = repository.split("/").map(encodeURIComponent);
  const issueBase = `${API}/repos/${owner}/${repo}/issues`;

  async function request(token, path, method = "GET", body) {
    if (typeof token !== "string" || !token.trim() || token.length > 4096 || /[\r\n]/.test(token)) {
      throw new Error("GitHub user token unavailable.");
    }
    return fetchImplementation(issueBase + path, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body ? { "Content-Type": "application/json" } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
  }

  async function responseJson(response) {
    const declared = response.headers.get("content-length");
    if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_RESPONSE_BYTES)) {
      throw new Error("GitHub response is too large.");
    }
    if (!response.body) throw new Error("GitHub response is missing.");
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
          throw new Error("GitHub response is too large.");
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      reader.releaseLock();
    }
    return JSON.parse(Buffer.concat(chunks, length).toString("utf8"));
  }

  async function permitted(context, action) {
    if (!validContext(context) || context.repository.toLowerCase() !== repository.toLowerCase()) {
      return false;
    }
    const result = await authorize({ ...context, action });
    return result?.allowed === true && result?.mapMatches === true;
  }

  async function currentIssue(token, number) {
    const response = await request(token, `/${number}`);
    if (!response.ok) return undefined;
    const issue = await responseJson(response);
    if (issue?.number !== number || issue.pull_request || !["open", "closed"].includes(issue.state))
      return undefined;
    return issue;
  }

  async function closeIssue(context) {
    try {
      if (!(await permitted(context, "close"))) return { closed: false };
      const stored = await journal.readOwned(context.submissionId, {
        repository,
        actorId: context.actorId
      });
      if (
        !stored ||
        stored.deliveryState !== "delivered" ||
        !stored.chatRef ||
        stored.chatRef !== context.chatRef
      )
        return { closed: false };
      const saved = JSON.parse(Buffer.from(stored.submissionBytes).toString("utf8"));
      if (
        saved.mapId !== context.mapId ||
        saved.issueNumber !== context.issueNumber ||
        saved.round !== context.round
      )
        return { closed: false };
      const token = await userToken(context);
      const claim = await journal.claimClose(context.submissionId);
      if (claim?.status === "previously_completed") {
        const issue = await currentIssue(token, context.issueNumber);
        return { closed: issue?.state === "closed" };
      }
      if (claim?.status !== "claimed") return { closed: false };
      let confirmed = false;
      try {
        const issue = await currentIssue(token, context.issueNumber);
        if (issue?.state === "closed") confirmed = true;
        else if (issue?.state === "open") {
          const response = await request(token, `/${context.issueNumber}`, "PATCH", {
            state: "closed"
          });
          if (response.ok) {
            const updated = await responseJson(response);
            confirmed = updated?.number === context.issueNumber && updated?.state === "closed";
          }
        }
      } catch {
        // A timeout after PATCH may mean the write succeeded. Do not retry it.
      }
      const recorded = await journal.recordClose(
        context.submissionId,
        confirmed ? "closed" : "unknown"
      );
      return { closed: confirmed && recorded?.status === "recorded" };
    } catch {
      return { closed: false };
    }
  }

  // The separate-Issue workflow is retired; use the existing map Issue.
  async function createRevisionIssue() {
    return { created: false, reason: "separate-issue-workflow-retired" };
  }

  return { closeIssue, createRevisionIssue };
}
