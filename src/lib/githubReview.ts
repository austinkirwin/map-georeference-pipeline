/** Client for an explicit reviewer-initiated GitHub Issue review submission.
 * GitHub credentials are supplied by the reviewer, never embedded in a URL,
 * bundled configuration, map export or log. A token saved in browser storage is
 * accessible to scripts on this origin; use only a narrowly scoped token.
 */
import type { ReviewSubmission } from "./issueReviewSection";
import {
  REVIEW_DATA_BRANCH,
  encodeReviewText,
  readReviewSubmissionFile,
  reviewContentsUrl
} from "./githubReviewStorage";
const TOKEN_KEY = "georef-github-review-token-v1";
const REPOSITORY = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9_.-]{1,100}$/;
const MAP_ID = /^[a-z0-9][a-z0-9-]{1,80}$/;
const TOKEN = /^[A-Za-z0-9_]{20,512}$/;
const STATUS_LABELS = [
  "queued",
  "tracing",
  "needs-review",
  "changes-requested",
  "approved",
  "failed"
] as const;
const API = "https://api.github.com";

export interface GitHubReviewRequest {
  repository: string;
  issueNumber: number;
  mapId: string;
  submission: ReviewSubmission;
  token: string;
  /** `approved` is reserved for an explicit human approval action. */
  targetStatus?: "changes-requested" | "approved";
  /** SHA seen at page load; null means the file was confirmed absent. */
  expectedSubmissionSha?: string | null;
}

export type GitHubReviewResult =
  | { status: "submitted"; savedSubmissionSha: string }
  | { status: "body-unconfirmed" }
  | { status: "saved-label-incomplete"; savedSubmissionSha: string }
  | { status: "invalid-review"; message: string }
  | { status: "rejected" };

export function saveReviewToken(storage: Storage, token: string): void {
  if (!TOKEN.test(token)) throw new Error("Enter a valid GitHub personal access token.");
  storage.setItem(TOKEN_KEY, token);
  if (storage.getItem(TOKEN_KEY) !== token) throw new Error("Browser storage is unavailable.");
}

export function readReviewToken(storage: Storage): string | undefined {
  const value = storage.getItem(TOKEN_KEY);
  return value !== null && TOKEN.test(value) ? value : undefined;
}

export function clearReviewToken(storage: Storage): void {
  storage.removeItem(TOKEN_KEY);
  if (storage.getItem(TOKEN_KEY) !== null) throw new Error("Unable to clear the token.");
}

/** The previously tab-only token is never copied into persistent storage. */
function clearLegacySessionToken(legacyStorage: () => Storage): void {
  try {
    clearReviewToken(legacyStorage());
  } catch {
    // Older session data is no longer read. The browser can deny storage access.
  }
}

/** Persist only on explicit save; best-effort removal of the old tab-only copy. */
export function savePersistentReviewToken(
  storage: Storage,
  token: string,
  legacyStorage: () => Storage
): void {
  saveReviewToken(storage, token);
  clearLegacySessionToken(legacyStorage);
}

export function forgetPersistentReviewToken(storage: Storage, legacyStorage: () => Storage): void {
  clearReviewToken(storage);
  clearLegacySessionToken(legacyStorage);
}

/** Refresh other tabs' UI without ever passing the token through events. */
export function watchPersistentReviewToken(
  storage: Storage,
  target: EventTarget,
  onChange: (saved: boolean) => void
): () => void {
  function refresh() {
    try {
      onChange(Boolean(readReviewToken(storage)));
    } catch {
      onChange(false);
    }
  }
  function onStorage(event: Event) {
    if ((event as StorageEvent).storageArea === storage) refresh();
  }
  target.addEventListener("storage", onStorage);
  target.addEventListener("focus", refresh);
  return () => {
    target.removeEventListener("storage", onStorage);
    target.removeEventListener("focus", refresh);
  };
}

function validInput(input: GitHubReviewRequest): boolean {
  return (
    typeof input.repository === "string" &&
    REPOSITORY.test(input.repository) &&
    !/^\.+$/.test(input.repository.split("/")[1]) &&
    Number.isSafeInteger(input.issueNumber) &&
    input.issueNumber > 0 &&
    typeof input.mapId === "string" &&
    MAP_ID.test(input.mapId) &&
    input.submission?.format === "map-georeference-review-submission" &&
    input.submission.version === "1.0" &&
    input.submission.status === "draft" &&
    input.submission.mapId === input.mapId &&
    input.submission.issueNumber === input.issueNumber &&
    typeof input.token === "string" &&
    TOKEN.test(input.token) &&
    (input.targetStatus === undefined ||
      input.targetStatus === "changes-requested" ||
      input.targetStatus === "approved")
  );
}

function sameIssue(
  issue: unknown,
  input: GitHubReviewRequest,
  repositoryUrl: string
): issue is Record<string, unknown> {
  if (!issue || typeof issue !== "object" || Array.isArray(issue)) return false;
  const data = issue as Record<string, unknown>;
  if (
    data.number !== input.issueNumber ||
    data.state !== "open" ||
    data.pull_request !== undefined ||
    typeof data.repository_url !== "string" ||
    data.repository_url.toLowerCase() !== repositoryUrl.toLowerCase() ||
    (typeof data.body !== "string" && data.body !== null) ||
    typeof data.title !== "string"
  )
    return false;
  const body = data.body ?? "";
  const markers = [
    ...body.matchAll(/<!--\s*map-intake:maps\/inbox\/([a-z0-9][a-z0-9-]{1,80})\/map\.json\s*-->/g)
  ];
  const markerPrefixes = [...body.matchAll(/<!--\s*map-intake:/gi)];
  if (markers.length !== markerPrefixes.length || markers.length > 1) return false;
  if (markers.length === 1) return markers[0][1] === input.mapId;
  // Legacy manually created Issues can identify the map in their title. The
  // GitHub Issue Form instead uses a fixed title prefix and a dedicated body
  // field. Both fields are user-editable: this routes a review, but does not
  // prove provenance or grant authority to the reviewer.
  const title = data.title.trim();
  const legacyTitle = title === `Map intake: ${input.mapId}`;
  if (!legacyTitle && !/^\[Map intake\]:[^\r\n]*$/.test(title)) return false;
  const normalized = body.replace(/\r\n?/g, "\n");
  const headings = [...normalized.matchAll(/^### Map identifier[ \t]*$/gm)];
  if (headings.length === 0) return legacyTitle;
  if (headings.length !== 1 || headings[0].index === undefined) return false;
  const after = normalized.slice(headings[0].index + headings[0][0].length);
  const nextHeading = after.search(/^###(?:[ \t]+|$)/m);
  const field = nextHeading < 0 ? after : after.slice(0, nextHeading);
  return field.trim() === input.mapId;
}

/**
 * Save a review file, verify its exact bytes, then mark the Issue for review.
 * The Issue body and map image are not modified. GitHub label operations are
 * separate requests and therefore cannot be made atomic with the file write.
 */
export async function markGitHubReview(
  input: GitHubReviewRequest,
  fetchImplementation: typeof fetch = fetch
): Promise<GitHubReviewResult> {
  if (!validInput(input) || typeof fetchImplementation !== "function")
    return { status: "rejected" };
  const path = input.repository.split("/").map(encodeURIComponent).join("/");
  const repositoryUrl = `${API}/repos/${path}`;
  const issueUrl = `${repositoryUrl}/issues/${input.issueNumber}`;
  const targetLabel = input.targetStatus ?? "changes-requested";
  const headers = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${input.token}`,
    "X-GitHub-Api-Version": "2022-11-28"
  };
  let issue: Record<string, unknown>;
  try {
    const response = await fetchImplementation(issueUrl, {
      headers,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) return { status: "rejected" };
    const parsed: unknown = await response.json();
    if (!sameIssue(parsed, input, repositoryUrl)) return { status: "rejected" };
    issue = parsed;
  } catch {
    return { status: "rejected" };
  }
  let encoded: string;
  let submittedText: string;
  try {
    submittedText = JSON.stringify(input.submission, null, 2);
    // Leave room for the exact submission and the AI revision together in the
    // bounded, base64-encoded review bundle used by the picker.
    if (new TextEncoder().encode(submittedText).byteLength > 512 * 1024)
      throw new Error(
        "The review data exceeds 512 KiB. Shorten or remove suggestion text and try again."
      );
    if (
      submittedText.includes(input.token) ||
      /\b(?:github_pat_[A-Za-z0-9_]{10,}|gh[pousr]_[A-Za-z0-9_]{10,}|sk-[A-Za-z0-9_-]{12,})\b/i.test(
        submittedText
      )
    )
      throw new Error(
        "The review data appears to contain a credential. Remove it before submitting."
      );
    if (/data:image\//i.test(submittedText))
      throw new Error("The review data must not contain an image.");
    encoded = encodeReviewText(submittedText);
  } catch (error) {
    return {
      status: "invalid-review",
      message: error instanceof Error ? error.message : "Invalid review."
    };
  }
  let bodyWriteAttempted = false;
  let confirmedSha: string | undefined;
  try {
    if (
      input.expectedSubmissionSha === undefined ||
      (input.expectedSubmissionSha !== null && !/^[a-f0-9]{40}$/i.test(input.expectedSubmissionSha))
    )
      return {
        status: "invalid-review",
        message: "Review data was not loaded. Reload the page before submitting."
      };
    let existing;
    try {
      existing = await readReviewSubmissionFile(input, fetchImplementation);
    } catch (error) {
      return {
        status: "invalid-review",
        message: error instanceof Error ? error.message : "Could not load review data."
      };
    }
    if ((existing?.sha ?? null) !== input.expectedSubmissionSha)
      return {
        status: "invalid-review",
        message:
          "The saved review changed since this page loaded. Reload and reconcile the latest review before submitting."
      };
    if (!Array.isArray(issue.labels)) return { status: "rejected" };
    const labels = issue.labels.map((value: unknown) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>).name
        : undefined
    );
    if (labels.some((name: unknown) => typeof name !== "string")) return { status: "rejected" };
    if (labels.some((name) => typeof name === "string" && name.toLowerCase() === "approved"))
      return {
        status: "invalid-review",
        message:
          "This Issue is already approved. Remove the approved label before saving a different review."
      };
    // The Issue may have been reviewed since the first read. Refuse
    // to remove statuses based on a stale snapshot; GitHub does not provide a
    // compare-and-set for labels, so a later race is still possible.
    const beforeLabels = await fetchImplementation(issueUrl, {
      headers,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(15000)
    });
    if (!beforeLabels.ok) return { status: "rejected" };
    const beforeCurrent: unknown = await beforeLabels.json();
    if (!sameIssue(beforeCurrent, input, repositoryUrl) || !Array.isArray(beforeCurrent.labels))
      return { status: "rejected" };
    const normalizeWorkflowNames = (values: unknown[]) => {
      const names = values.map((value: unknown) => {
        const name =
          value && typeof value === "object" && !Array.isArray(value)
            ? (value as Record<string, unknown>).name
            : undefined;
        return typeof name === "string" ? name.toLowerCase() : undefined;
      });
      if (names.some((name) => name === undefined)) return undefined;
      return names.filter((name) => STATUS_LABELS.some((status) => status === name)).sort();
    };
    const originalStatus = normalizeWorkflowNames(issue.labels);
    const currentStatus = normalizeWorkflowNames(beforeCurrent.labels);
    if (
      !originalStatus ||
      !currentStatus ||
      JSON.stringify(originalStatus) !== JSON.stringify(currentStatus) ||
      beforeCurrent.body !== issue.body
    )
      return { status: "rejected" };
    // Contents API enforces an optimistic compare-and-set with the prior blob SHA.
    bodyWriteAttempted = true;
    const update = await fetchImplementation(reviewContentsUrl(input), {
      method: "PUT",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        message: `Save review for ${input.mapId} #${input.issueNumber}`,
        content: encoded,
        branch: REVIEW_DATA_BRANCH,
        ...(existing ? { sha: existing.sha } : {})
      }),
      redirect: "error",
      signal: AbortSignal.timeout(15000)
    });
    if (update.status === 401)
      return {
        status: "invalid-review",
        message:
          "GitHub rejected the saved token (HTTP 401). Check its validity and repository access, then save an updated token in this browser."
      };
    if (update.status === 403)
      return {
        status: "invalid-review",
        message:
          "GitHub denied the review file write (HTTP 403). Check that your token has Contents read and write access to this repository, and check branch protection or rate limits."
      };
    if (update.status === 404)
      return {
        status: "invalid-review",
        message:
          "GitHub could not access the repository or review-data branch for writing (HTTP 404). Check the token's repository access and branch availability."
      };
    if (update.status === 429)
      return {
        status: "invalid-review",
        message: "GitHub rate-limited the review file write (HTTP 429). Wait before trying again."
      };
    if (update.status === 409 || update.status === 422)
      return {
        status: "invalid-review",
        message:
          "The review file changed or GitHub rejected the write. Download the review submission JSON to preserve your work, then check for conflicting changes and branch permissions before reloading or retrying."
      };
    if (!update.ok) return { status: "body-unconfirmed" };
    const saved = await readReviewSubmissionFile(input, fetchImplementation);
    if (!saved || saved.text !== submittedText) return { status: "body-unconfirmed" };
    confirmedSha = saved.sha;
    // File and Issue labels are separate operations. Recheck immediately before
    // labeling so a known newer review is never marked as this action's result.
    const beforeLabel = await readReviewSubmissionFile(input, fetchImplementation);
    if (!beforeLabel || beforeLabel.sha !== confirmedSha || beforeLabel.text !== submittedText)
      return { status: "saved-label-incomplete", savedSubmissionSha: confirmedSha };
    const add = await fetchImplementation(`${issueUrl}/labels`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ labels: [targetLabel, "map:intake"] }),
      redirect: "error",
      signal: AbortSignal.timeout(15000)
    });
    if (!add.ok) return { status: "saved-label-incomplete", savedSubmissionSha: confirmedSha };
    for (const name of STATUS_LABELS) {
      if (name === targetLabel) continue;
      const actualName = labels.find(
        (label: unknown) => typeof label === "string" && label.toLowerCase() === name
      );
      if (typeof actualName !== "string") continue;
      const removed = await fetchImplementation(
        `${issueUrl}/labels/${encodeURIComponent(actualName)}`,
        {
          method: "DELETE",
          headers,
          redirect: "error",
          signal: AbortSignal.timeout(15000)
        }
      );
      if (!removed.ok && removed.status !== 404)
        return { status: "saved-label-incomplete", savedSubmissionSha: confirmedSha };
    }
    // GitHub provides no atomic compare-and-set for these separate calls.
    // Re-read the Issue to detect conflicting states visible at completion.
    const refreshed = await fetchImplementation(issueUrl, {
      headers,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(15000)
    });
    if (!refreshed.ok)
      return { status: "saved-label-incomplete", savedSubmissionSha: confirmedSha };
    const current: unknown = await refreshed.json();
    if (
      !sameIssue(current, input, repositoryUrl) ||
      current.body !== issue.body ||
      !Array.isArray(current.labels)
    )
      return { status: "saved-label-incomplete", savedSubmissionSha: confirmedSha };
    const currentNames = current.labels.map((value: unknown) => {
      const name =
        value && typeof value === "object" && !Array.isArray(value)
          ? (value as Record<string, unknown>).name
          : undefined;
      return typeof name === "string" ? name.toLowerCase() : undefined;
    });
    if (
      currentNames.some((name: unknown) => typeof name !== "string") ||
      !currentNames.includes("map:intake") ||
      !currentNames.includes(targetLabel) ||
      STATUS_LABELS.some((name) => name !== targetLabel && currentNames.includes(name))
    )
      return { status: "saved-label-incomplete", savedSubmissionSha: confirmedSha };
    const afterLabel = await readReviewSubmissionFile(input, fetchImplementation);
    if (!afterLabel || afterLabel.sha !== confirmedSha || afterLabel.text !== submittedText)
      return { status: "saved-label-incomplete", savedSubmissionSha: confirmedSha };
    return { status: "submitted", savedSubmissionSha: confirmedSha };
  } catch {
    return confirmedSha
      ? { status: "saved-label-incomplete", savedSubmissionSha: confirmedSha }
      : bodyWriteAttempted
        ? { status: "body-unconfirmed" }
        : { status: "rejected" };
  }
}
