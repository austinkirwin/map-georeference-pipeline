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
 * - revisionStore: validates a durable revision, authorizes public metadata,
 *   and provides a trusted picker resolver that refuses an unbound revision;
 *   getPublishable must attest a prepared `trusted-revision-resolver` binding.
 *   bindCreatedIssue must durably bind the returned Issue number to this exact
 *   repository, map, revision and submission, and resolveIssueBinding must
 *   independently read that binding before the picker enables submissions;
 * - revisionJournal: durable, atomic claim/record by submission ID and round.
 * Construct an instance per verified request and bind its authorize and
 * userToken closures to that request's authenticated session. Neither
 * authorization nor persistence has an unsafe default. A claimed
 * operation with an uncertain outcome MUST NOT be automatically retried.
 * GitHub issue PATCH is not conditional: a concurrent human change between a
 * GET and PATCH cannot be ruled out. Operators must reconcile such cases.
 *
 * The revision store MUST confirm that the picker can actually load the exact
 * revision, and that publishing its link/metadata is authorized. This module
 * does not implement a revision loader or publication policy.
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
  const picker = pickerBase(pickerUrl);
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

  async function createRevisionIssue(context) {
    try {
      if (!(await permitted(context, "create-revision"))) return { created: false };
      const stored = await journal.readOwned(context.submissionId, {
        repository,
        actorId: context.actorId
      });
      if (!stored || stored.deliveryState !== "delivered" || stored.closeState !== "closed")
        return { created: false };
      const saved = JSON.parse(Buffer.from(stored.submissionBytes).toString("utf8"));
      if (
        saved.mapId !== context.mapId ||
        saved.issueNumber !== context.issueNumber ||
        saved.round !== context.round
      )
        return { created: false };
      const revision = await revisionStore.getPublishable(context);
      if (
        revision?.validated !== true ||
        revision.publicationAuthorized !== true ||
        revision.availableInPicker !== true ||
        revision.issueBinding?.strategy !== "trusted-revision-resolver" ||
        revision.issueBinding?.prepared !== true ||
        typeof revisionStore.bindCreatedIssue !== "function" ||
        typeof revisionStore.resolveIssueBinding !== "function" ||
        context.round >= 9999 ||
        typeof revision.revisionId !== "string" ||
        !DIGEST.test(revision.revisionId ?? "")
      )
        return { created: false };
      const token = await userToken(context);
      // A previous successful close does not prove the Issue remains closed.
      // GitHub does not offer a conditional create tied to this read, so a
      // concurrent reopen after this check still requires reconciliation.
      const previousIssue = await currentIssue(token, context.issueNumber);
      if (previousIssue?.state !== "closed") return { created: false };
      const claim = await revisionJournal.claim({ ...context, revisionId: revision.revisionId });
      if (claim?.status !== "claimed") return { created: false };
      const link = new URL(picker);
      link.searchParams.set("map", context.mapId);
      link.searchParams.set("revision", revision.revisionId);
      const body = [
        `<!-- georef-review-revision:${context.submissionId}:${revision.revisionId} -->`,
        "AI-assisted draft for human review; it is not an approved alignment.",
        `Previous review Issue: #${context.issueNumber}`,
        `Review round: ${context.round + 1}`,
        `[Open the draft in the picker](${link.href})`,
        "Review the source, fit and independent check points, residuals, and uncertainty."
      ].join("\n\n");
      let number;
      try {
        const response = await request(token, "", "POST", {
          title: `Map review: ${context.mapId} (round ${context.round + 1})`,
          body
        });
        if (response.ok) {
          const issue = await responseJson(response);
          if (Number.isSafeInteger(issue?.number) && issue.number > 0 && !issue.pull_request) {
            number = issue.number;
          }
        }
      } catch {
        // Creation may have succeeded; reconciliation must happen out of band.
      }
      let recorded;
      try {
        recorded = await revisionJournal.record({
          ...context,
          revisionId: revision.revisionId,
          outcome: number ? "created" : "unknown",
          ...(number ? { issueNumberCreated: number } : {})
        });
      } catch {
        return number
          ? { created: false, issueNumber: number, reason: "binding-unconfirmed" }
          : { created: false };
      }
      if (!number) return { created: false };
      if (recorded?.status !== "recorded")
        return { created: false, issueNumber: number, reason: "binding-unconfirmed" };
      // The Issue number is not available before POST. A separate trusted
      // resolver must bind it before a revision-only picker link is usable;
      // without that durable binding the picker must fail closed.
      try {
        const bindingContext = {
          ...context,
          revisionId: revision.revisionId,
          issueNumberCreated: number
        };
        const bound = await revisionStore.bindCreatedIssue(bindingContext);
        if (bound?.status !== "bound") throw new Error("Binding unavailable.");
        const resolved = await revisionStore.resolveIssueBinding(bindingContext);
        if (
          resolved?.repository !== repository ||
          resolved.mapId !== context.mapId ||
          resolved.revisionId !== revision.revisionId ||
          resolved.submissionId !== context.submissionId ||
          resolved.issueNumber !== number
        )
          throw new Error("Binding mismatch.");
        return { created: true, issueNumber: number };
      } catch {
        // Do not retry POST after a binding failure; the Issue already exists.
        return { created: false, issueNumber: number, reason: "binding-unconfirmed" };
      }
    } catch {
      return { created: false };
    }
  }

  return { closeIssue, createRevisionIssue };
}
