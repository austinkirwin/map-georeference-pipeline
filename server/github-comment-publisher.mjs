/* global fetch, AbortSignal */
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const MAP = /^[a-z0-9][a-z0-9-]{1,80}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const MAX_RESPONSE_BYTES = 128 * 1024;
const MAX_COMMENT_DEADLINE_MS = 5 * 60 * 1000;

async function boundedJson(response) {
  const declared = response.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_RESPONSE_BYTES))
    throw new Error("Response too large.");
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Response unavailable.");
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error("Response too large.");
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks, length).toString("utf8"));
}

/**
 * Construct once per authenticated request. Authorization and token callbacks
 * must be bound to that request, not a global actor-to-token map. They must
 * recheck the user's current repository permission, trusted Issue-to-map
 * association, and open Issue state. Configure createGithubReviewAuthorizer
 * with requireOpen: true when using it for this queue. The journal must be
 * durable, atomic and private. Unknown writes
 * require manual reconciliation; never retry a GitHub POST automatically.
 */
export function createGitHubCommentPublisher({
  repository,
  authorize,
  userToken,
  journal,
  fetchImplementation = fetch,
  now = Date.now
}) {
  if (
    typeof repository !== "string" ||
    !REPO.test(repository) ||
    repository.split("/").some((part) => part === "." || part === "..") ||
    typeof authorize !== "function" ||
    typeof userToken !== "function" ||
    !journal ||
    typeof journal.claim !== "function" ||
    typeof journal.record !== "function" ||
    typeof fetchImplementation !== "function" ||
    typeof now !== "function"
  )
    throw new Error("Issue comment publisher is not configured.");
  const path = repository.split("/").map(encodeURIComponent).join("/");
  return async function publish(input) {
    if (
      !input ||
      typeof input.actorId !== "string" ||
      !input.actorId.trim() ||
      input.actorId.length > 256 ||
      typeof input.mapId !== "string" ||
      !MAP.test(input.mapId) ||
      !Number.isSafeInteger(input.issueNumber) ||
      input.issueNumber < 1 ||
      typeof input.idempotencyKey !== "string" ||
      !UUID.test(input.idempotencyKey) ||
      typeof input.comment !== "string" ||
      !Number.isSafeInteger(input.expiresAt) ||
      input.comment.length > 16000 ||
      !input.comment.startsWith(
        `<!-- georef-control-points:map=${input.mapId};issue=${input.issueNumber} -->\n`
      ) ||
      (input.comment.match(/<!--\s*georef-control-points:/gi) ?? []).length !== 1
    )
      return { status: "forbidden" };
    const initialTime = now();
    if (
      !Number.isSafeInteger(initialTime) ||
      initialTime < 0 ||
      input.expiresAt <= initialTime ||
      input.expiresAt > initialTime + MAX_COMMENT_DEADLINE_MS
    )
      return { status: "expired" };
    const authorization = await authorize({
      actorId: input.actorId,
      repository,
      mapId: input.mapId,
      issueNumber: input.issueNumber
    });
    if (authorization?.allowed !== true || authorization?.mapMatches !== true)
      return { status: "forbidden" };
    const token = await userToken();
    if (typeof token !== "string" || !token.trim() || token.length > 4096 || /[\r\n]/.test(token))
      return { status: "forbidden" };
    const context = {
      repository,
      actorId: input.actorId,
      mapId: input.mapId,
      issueNumber: input.issueNumber,
      idempotencyKey: input.idempotencyKey,
      expiresAt: input.expiresAt,
      contentDigest: createHash("sha256").update(input.comment, "utf8").digest("hex")
    };
    const beforeClaim = now();
    if (!Number.isSafeInteger(beforeClaim) || beforeClaim < 0 || input.expiresAt <= beforeClaim)
      return { status: "expired" };
    const claimed = await journal.claim(context);
    if (claimed?.status === "posted") return claimed;
    if (claimed?.status === "conflict") return { status: "conflict" };
    if (claimed?.status !== "claimed") return { status: "unknown" };
    const beforePost = now();
    if (!Number.isSafeInteger(beforePost) || beforePost < 0 || input.expiresAt <= beforePost) {
      try {
        await journal.record(context, { status: "unknown" });
      } catch {
        /* claimed state remains uncertain */
      }
      return { status: "unknown" };
    }
    let commentId;
    try {
      const response = await fetchImplementation(
        `https://api.github.com/repos/${path}/issues/${input.issueNumber}/comments`,
        {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(10000),
          headers: {
            Accept: "application/vnd.github+json",
            Authorization: `Bearer ${token}`,
            "X-GitHub-Api-Version": "2022-11-28",
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ body: input.comment })
        }
      );
      if (response.ok) {
        const json = await boundedJson(response);
        if (Number.isSafeInteger(json?.id) && json.id > 0) commentId = json.id;
      }
    } catch {
      // The POST may have succeeded even if the response was lost.
    }
    try {
      const recorded = await journal.record(
        context,
        commentId ? { status: "posted", commentId } : { status: "unknown" }
      );
      if (recorded?.status === "recorded" && commentId) return { status: "posted", commentId };
    } catch {
      // A lost durable record is uncertain even if GitHub answered success.
    }
    return { status: "unknown" };
  };
}
