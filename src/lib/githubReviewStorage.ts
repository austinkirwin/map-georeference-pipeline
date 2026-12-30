/** Repository-backed draft transport. The token is sent only to GitHub's API. */
export const REVIEW_DATA_BRANCH = "georeference-review-data";
const API = "https://api.github.com";
const MAX_FILE_BYTES = 900 * 1024;
const REPOSITORY = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9_.-]{1,100}$/;
const MAP_ID = /^[a-z0-9][a-z0-9-]{1,80}$/;

export interface ReviewFileLocation {
  repository: string;
  mapId: string;
  issueNumber: number;
  token?: string;
}

export interface ReviewFile {
  sha: string;
  text: string;
}

export function reviewDataPath(
  mapId: string,
  issueNumber: number,
  file: "submission.json" | "ai-draft.json" = "submission.json"
): string {
  if (!MAP_ID.test(mapId) || !Number.isSafeInteger(issueNumber) || issueNumber < 1)
    throw new Error("Invalid map or Issue identifier.");
  if (file !== "submission.json" && file !== "ai-draft.json")
    throw new Error("Invalid review file.");
  return `reviews/${mapId}/issues/${issueNumber}/${file}`;
}

export const reviewSubmissionPath = reviewDataPath;

export function reviewRepositoryUrl(repository: string): string {
  if (!REPOSITORY.test(repository) || /^\.+$/.test(repository.split("/")[1]))
    throw new Error("Invalid repository.");
  return `${API}/repos/${repository.split("/").map(encodeURIComponent).join("/")}`;
}

export function reviewApiHeaders(token?: string): Record<string, string> {
  return {
    Accept: "application/vnd.github+json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    "X-GitHub-Api-Version": "2022-11-28"
  };
}

export function reviewContentsUrl(
  location: ReviewFileLocation,
  file: "submission.json" | "ai-draft.json" = "submission.json"
): string {
  const path = reviewDataPath(location.mapId, location.issueNumber, file);
  return `${reviewRepositoryUrl(location.repository)}/contents/${path.split("/").map(encodeURIComponent).join("/")}`;
}

export function encodeReviewText(text: string): string {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > MAX_FILE_BYTES) throw new Error("The review data exceeds the 900 KiB limit.");
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

/** Reads only this Issue's deterministic file. A missing file is returned as null. */
export async function readReviewFile(
  location: ReviewFileLocation,
  fetchImplementation: typeof fetch = fetch,
  file: "submission.json" | "ai-draft.json" = "submission.json",
  options: { allowMissingBranch?: boolean; onMissingBranch?: () => void } = {}
): Promise<ReviewFile | null> {
  const branch = await fetchImplementation(
    `${reviewRepositoryUrl(location.repository)}/branches/${REVIEW_DATA_BRANCH}`,
    {
      headers: reviewApiHeaders(location.token),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(15000)
    }
  );
  if (branch.status === 404 && options.allowMissingBranch) {
    options.onMissingBranch?.();
    return null;
  }
  if (!branch.ok)
    throw new Error(
      "The georeference-review-data branch is missing or inaccessible. Create it and grant the token repository Contents access."
    );
  const url = `${reviewContentsUrl(location, file)}?ref=${encodeURIComponent(REVIEW_DATA_BRANCH)}`;
  const response = await fetchImplementation(url, {
    headers: reviewApiHeaders(location.token),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(15000)
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Could not read the review data file from GitHub.");
  const declared = Number(response.headers.get("content-length"));
  if (declared > 1500000) throw new Error("The review data file is too large.");
  if (!response.body) throw new Error("GitHub returned an empty review response.");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    length += part.value.length;
    if (length > 1500000) {
      await reader.cancel();
      throw new Error("The review data response is too large.");
    }
    chunks.push(part.value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("GitHub returned an invalid review data file.");
  const data = value as Record<string, unknown>;
  if (
    data.type !== "file" ||
    typeof data.sha !== "string" ||
    !/^[a-f0-9]{40}$/i.test(data.sha) ||
    typeof data.content !== "string" ||
    data.encoding !== "base64" ||
    typeof data.size !== "number" ||
    data.size > MAX_FILE_BYTES ||
    data.size < 0 ||
    data.content.length > 1400000
  )
    throw new Error("GitHub returned an invalid review data file.");
  const base64 = data.content.replace(/\s/g, "");
  let binary: string;
  try {
    binary = atob(base64);
  } catch {
    throw new Error("GitHub returned an invalid review data file.");
  }
  if (binary.length !== data.size || btoa(binary) !== base64)
    throw new Error("GitHub returned an invalid review data file.");
  const fileBytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(fileBytes);
  } catch {
    throw new Error("GitHub returned a review data file that is not valid UTF-8.");
  }
  return { sha: data.sha, text };
}

export const readReviewSubmissionFile = readReviewFile;
