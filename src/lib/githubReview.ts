/** Client for an explicit reviewer-initiated GitHub Issue comment.
 * GitHub credentials are supplied by the reviewer, never embedded in a URL,
 * bundled configuration, map export or log. A token saved in browser storage is
 * accessible to scripts on this origin; use only a narrowly scoped token.
 */
const TOKEN_KEY = "georef-github-review-token-v1";
const REPOSITORY = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9_.-]{1,100}$/;
const MAP_ID = /^[a-z0-9][a-z0-9-]{1,80}$/;
const TOKEN = /^[A-Za-z0-9_]{20,512}$/;
const CREDENTIAL_IN_TEXT =
  /\b(?:github_pat_[A-Za-z0-9_]{10,}|gh[pousr]_[A-Za-z0-9_]{10,}|sk-[A-Za-z0-9_-]{12,})\b/;
const MAX_COMMENT = 16000;
const STATUS_LABELS = [
  "queued",
  "tracing",
  "needs-review",
  "changes-requested",
  "approved",
  "failed"
] as const;
const TARGET_LABEL = "changes-requested";
const API = "https://api.github.com";

export interface GitHubReviewRequest {
  repository: string;
  issueNumber: number;
  mapId: string;
  comment: string;
  token: string;
}

export type GitHubReviewResult =
  | { status: "posted"; commentId: number }
  | { status: "posted-label-incomplete"; commentId: number }
  | { status: "unknown" }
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
    typeof input.token === "string" &&
    TOKEN.test(input.token) &&
    typeof input.comment === "string" &&
    input.comment.length <= MAX_COMMENT &&
    !input.comment.includes(input.token) &&
    !CREDENTIAL_IN_TEXT.test(input.comment) &&
    input.comment.startsWith(
      `<!-- georef-control-points:map=${input.mapId};issue=${input.issueNumber} -->\n`
    ) &&
    (input.comment.match(/<!--\s*georef-control-points:/gi) ?? []).length === 1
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
 * Post once, then update only known workflow labels. A failure after comment
 * POST begins is never retried automatically. In an uncertain case the user
 * must inspect the Issue before initiating a new submission. Label changes are
 * separate GitHub calls and can partially fail after a comment is confirmed.
 */
export async function postGitHubReview(
  input: GitHubReviewRequest,
  fetchImplementation: typeof fetch = fetch
): Promise<GitHubReviewResult> {
  if (!validInput(input) || typeof fetchImplementation !== "function")
    return { status: "rejected" };
  const path = input.repository.split("/").map(encodeURIComponent).join("/");
  const repositoryUrl = `${API}/repos/${path}`;
  const issueUrl = `${repositoryUrl}/issues/${input.issueNumber}`;
  const headers = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${input.token}`,
    "X-GitHub-Api-Version": "2022-11-28"
  };
  let issue: Record<string, unknown>;
  try {
    const response = await fetchImplementation(issueUrl, {
      headers,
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
  let commentId: number;
  try {
    const response = await fetchImplementation(`${issueUrl}/comments`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ body: input.comment }),
      redirect: "error",
      signal: AbortSignal.timeout(15000)
    });
    // Any response after an attempted write may be ambiguous. Never repeat it.
    if (!response.ok) return { status: "unknown" };
    const data: unknown = await response.json();
    if (!data || typeof data !== "object" || Array.isArray(data)) return { status: "unknown" };
    const candidate = data as Record<string, unknown>;
    if (
      typeof candidate.id !== "number" ||
      !Number.isSafeInteger(candidate.id) ||
      candidate.id < 1 ||
      typeof candidate.issue_url !== "string" ||
      candidate.issue_url.toLowerCase() !== issueUrl.toLowerCase()
    )
      return { status: "unknown" };
    commentId = candidate.id;
  } catch {
    return { status: "unknown" };
  }

  try {
    if (!Array.isArray(issue.labels)) return { status: "posted-label-incomplete", commentId };
    const labels = issue.labels.map((value: unknown) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>).name
        : undefined
    );
    if (labels.some((name: unknown) => typeof name !== "string"))
      return { status: "posted-label-incomplete", commentId };
    // The Issue may have been reviewed while the comment was posting. Refuse
    // to remove statuses based on a stale snapshot; GitHub does not provide a
    // compare-and-set for labels, so a later race is still possible.
    const beforeLabels = await fetchImplementation(issueUrl, {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(15000)
    });
    if (!beforeLabels.ok) return { status: "posted-label-incomplete", commentId };
    const beforeCurrent: unknown = await beforeLabels.json();
    if (!sameIssue(beforeCurrent, input, repositoryUrl) || !Array.isArray(beforeCurrent.labels))
      return { status: "posted-label-incomplete", commentId };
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
      JSON.stringify(originalStatus) !== JSON.stringify(currentStatus)
    )
      return { status: "posted-label-incomplete", commentId };
    const add = await fetchImplementation(`${issueUrl}/labels`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ labels: [TARGET_LABEL] }),
      redirect: "error",
      signal: AbortSignal.timeout(15000)
    });
    if (!add.ok) return { status: "posted-label-incomplete", commentId };
    for (const name of STATUS_LABELS) {
      if (name === TARGET_LABEL) continue;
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
        return { status: "posted-label-incomplete", commentId };
    }
    // GitHub provides no atomic compare-and-set for these separate calls.
    // Re-read the Issue to detect conflicting states visible at completion.
    const refreshed = await fetchImplementation(issueUrl, {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(15000)
    });
    if (!refreshed.ok) return { status: "posted-label-incomplete", commentId };
    const current: unknown = await refreshed.json();
    if (!sameIssue(current, input, repositoryUrl) || !Array.isArray(current.labels))
      return { status: "posted-label-incomplete", commentId };
    const currentNames = current.labels.map((value: unknown) => {
      const name =
        value && typeof value === "object" && !Array.isArray(value)
          ? (value as Record<string, unknown>).name
          : undefined;
      return typeof name === "string" ? name.toLowerCase() : undefined;
    });
    if (
      currentNames.some((name: unknown) => typeof name !== "string") ||
      !currentNames.includes(TARGET_LABEL) ||
      STATUS_LABELS.some((name) => name !== TARGET_LABEL && currentNames.includes(name))
    )
      return { status: "posted-label-incomplete", commentId };
    return { status: "posted", commentId };
  } catch {
    return { status: "posted-label-incomplete", commentId };
  }
}
