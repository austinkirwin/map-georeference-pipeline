/** Read an explicitly selected draft from GitHub; remote text is untrusted data. */
import { readReviewFile } from "./githubReviewStorage";
const API = "https://api.github.com";
const REPOSITORY = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9_.-]{1,100}$/;
const MAP_ID = /^[a-z0-9][a-z0-9-]{1,80}$/;
const TOKEN = /^[A-Za-z0-9_]{20,512}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const MAX_RESPONSE_BYTES = 512 * 1024;
const MAX_ENCODED_BYTES = 60 * 1024;

const REVISION_START = "<!-- georef-ai-revision-bundle:start -->";
const REVISION_END = "<!-- georef-ai-revision-bundle:end -->";
const REVISION_JSON_START = "<!-- georef-ai-revision-json-base64:start -->";
const REVISION_JSON_END = "<!-- georef-ai-revision-json-base64:end -->";
const SOURCE_START = "<!-- georef-review-submission:start -->";
const SOURCE_END = "<!-- georef-review-submission:end -->";
const SOURCE_JSON_START = "<!-- georef-review-submission-json-base64:start -->";
const SOURCE_JSON_END = "<!-- georef-review-submission-json-base64:end -->";
const DRAFTS_START = "<!-- georef-ai-drafts:start -->";
const DRAFTS_END = "<!-- georef-ai-drafts:end -->";
const DRAFT_SOURCE_START = "<!-- georef-ai-draft-source-base64:start -->";
const DRAFT_SOURCE_END = "<!-- georef-ai-draft-source-base64:end -->";

export interface IssueRevisionRequest {
  repository: string;
  mapId: string;
  issueNumber: number;
  token?: string;
}

export interface IssueRevisionFiles {
  sourceBytes: Uint8Array;
  revisionBytes: Uint8Array;
  sourceIssueNumber: number;
  reviewIssueNumber: number;
  /** Completed AI draft number for the same-Issue workflow, when available. */
  draftNumber?: number;
  /** Whether the current human submission is the one reviewed in this draft. */
  currentSubmissionMatches?: boolean;
}

/** Follow at most one explicitly linked same-repository Issue; never fetch a URL from the body. */
function linkedReviewIssue(body: string, repository: string, sourceIssue: number): number {
  const escaped = repository.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(
    `https:\\/\\/github\\.com\\/${escaped}\\/issues\\/([1-9][0-9]{0,15})(?=$|[\\s)>\\]#?])`,
    "gi"
  );
  const issues = new Set<number>();
  for (const match of body.matchAll(pattern)) {
    const number = Number(match[1]);
    if (Number.isSafeInteger(number) && number !== sourceIssue) issues.add(number);
  }
  if (issues.size !== 1) throw new Error("The Issue's review data is missing or ambiguous.");
  return [...issues][0];
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function count(value: string, fragment: string): number {
  return value.split(fragment).length - 1;
}

/** Exact unique markers and ordering prevent ambiguous or forged sections. */
function section(body: string, start: string, end: string, prefix: RegExp): string {
  const found = [...body.matchAll(prefix)];
  if (found.length !== 2 || count(body, start) !== 1 || count(body, end) !== 1)
    throw new Error("The Issue's review data is missing or ambiguous.");
  const begin = body.indexOf(start) + start.length;
  const finish = body.indexOf(end);
  if (finish < begin) throw new Error("The Issue's review data is malformed.");
  return body.slice(begin, finish);
}

function decodeBase64(value: string, maxEncodedBytes = MAX_ENCODED_BYTES): Uint8Array {
  if (value.length > maxEncodedBytes || !/^[A-Za-z0-9+/]+={0,2}$/.test(value))
    throw new Error("The Issue's review data is malformed or too large.");
  try {
    const decoded = atob(value);
    if (btoa(decoded) !== value || !decoded.length) throw new Error();
    const bytes = Uint8Array.from(decoded, (character) => character.charCodeAt(0));
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return bytes;
  } catch {
    throw new Error("The Issue's review data is not valid encoded UTF-8.");
  }
}

function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Error("The Issue's review file is not valid UTF-8 JSON.");
  }
}

function sourceBytes(body: string): Uint8Array {
  const outer = section(body, SOURCE_START, SOURCE_END, /<!--\s*georef-review-submission:/gi);
  // Reject extra inner markers outside the bounded section as well.
  const inner = section(
    body,
    SOURCE_JSON_START,
    SOURCE_JSON_END,
    /<!--\s*georef-review-submission-json-base64:/gi
  );
  if (!outer.includes(SOURCE_JSON_START) || !outer.includes(SOURCE_JSON_END))
    throw new Error("The source Issue's review data is malformed.");
  const match = /^\r?\n([A-Za-z0-9+/]+={0,2})\r?\n$/.exec(inner);
  if (!match) throw new Error("The source Issue's review data is malformed.");
  return decodeBase64(match[1]);
}

/** The same-Issue draft embeds its exact historical submission, not the mutable current one. */
function sameIssueDraft(body: string): { sourceBytes: Uint8Array; draftNumber: number } {
  const outer = section(body, DRAFTS_START, DRAFTS_END, /<!--\s*georef-ai-drafts:/gi);
  const inner = section(
    body,
    DRAFT_SOURCE_START,
    DRAFT_SOURCE_END,
    /<!--\s*georef-ai-draft-source-base64:/gi
  );
  if (
    !outer.includes(DRAFT_SOURCE_START) ||
    !outer.includes(DRAFT_SOURCE_END) ||
    !outer.includes(REVISION_START) ||
    !outer.includes(REVISION_END)
  )
    throw new Error("The Issue's draft source data is malformed.");
  const markers = [...body.matchAll(/<!--\s*georef-ai-draft-number:/gi)];
  const numberMarkers = [...body.matchAll(/<!-- georef-ai-draft-number:([1-9][0-9]{0,3}) -->/g)];
  const marker = numberMarkers[0];
  if (markers.length !== 1 || numberMarkers.length !== 1 || !marker || !outer.includes(marker[0]))
    throw new Error("The Issue's draft number is missing or ambiguous.");
  const source = /^\r?\n([A-Za-z0-9+/]+={0,2})\r?\n$/.exec(inner);
  if (!source) throw new Error("The Issue's draft source data is malformed.");
  return { sourceBytes: decodeBase64(source[1]), draftNumber: Number(marker[1]) };
}

function revisionBundle(body: string): {
  sourceIssueNumber: number;
  revisionSha256: string;
  revisionBytes: Uint8Array;
} {
  const outer = section(body, REVISION_START, REVISION_END, /<!--\s*georef-ai-revision-bundle:/gi);
  // The entire inner block has exactly one canonical representation.
  const inner = section(
    body,
    REVISION_JSON_START,
    REVISION_JSON_END,
    /<!--\s*georef-ai-revision-json-base64:/gi
  );
  const pattern = new RegExp(
    `^\\r?\\nsource-issue:([1-9][0-9]*)\\r?\\nrevision-sha256:([a-f0-9]{64})\\r?\\n${REVISION_JSON_START}\\r?\\n[A-Za-z0-9+/]+={0,2}\\r?\\n${REVISION_JSON_END}\\r?\\n$`
  );
  const match = pattern.exec(outer);
  const innerMatch = /^\r?\n([A-Za-z0-9+/]+={0,2})\r?\n$/.exec(inner);
  const issueNumber = Number(match?.[1]);
  if (!match || !innerMatch || !Number.isSafeInteger(issueNumber) || issueNumber < 1)
    throw new Error("The follow-up Issue's revision data is malformed.");
  return {
    sourceIssueNumber: issueNumber,
    revisionSha256: match[2],
    revisionBytes: decodeBase64(innerMatch[1])
  };
}

/** Route only Issues identifying the requested map. Editable metadata is not proof of provenance. */
function mapMatches(title: string, body: string, mapId: string): boolean {
  const matches = [
    ...body.matchAll(/<!--\s*map-intake:maps\/inbox\/([a-z0-9][a-z0-9-]{1,80})\/map\.json\s*-->/g)
  ];
  if ([...body.matchAll(/<!--\s*map-intake:/gi)].length !== matches.length || matches.length > 1)
    return false;
  if (matches.length === 1) return matches[0][1] === mapId;
  const legacy = title.trim() === `Map intake: ${mapId}`;
  if (!legacy && !/^\[Map intake\]:[^\r\n]*$/.test(title.trim())) return false;
  const normalized = body.replace(/\r\n?/g, "\n");
  const headings = [...normalized.matchAll(/^### Map identifier[ \t]*$/gm)];
  if (headings.length === 0) return legacy;
  if (headings.length !== 1 || headings[0].index === undefined) return false;
  const after = normalized.slice(headings[0].index + headings[0][0].length);
  const next = after.search(/^###(?:[ \t]+|$)/m);
  return (next < 0 ? after : after.slice(0, next)).trim() === mapId;
}

async function readBoundedResponse(response: Response): Promise<unknown> {
  if (!response.ok || !response.body)
    throw new Error("GitHub could not provide the requested Issue.");
  const reported = Number(response.headers.get("content-length"));
  if (Number.isFinite(reported) && reported > MAX_RESPONSE_BYTES)
    throw new Error("The requested Issue is too large.");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.byteLength;
      if (length > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error("The requested Issue is too large.");
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return parseJson(bytes);
}

async function hash(bytes: Uint8Array): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error("This browser cannot verify review checksums.");
  const stable = new Uint8Array(bytes);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", stable.buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Fetches only verified Issues in the selected repository from the fixed GitHub API. */
export async function loadIssueRevision(
  input: IssueRevisionRequest,
  fetchImplementation: typeof fetch = fetch
): Promise<IssueRevisionFiles> {
  if (
    !input ||
    typeof input.repository !== "string" ||
    !REPOSITORY.test(input.repository) ||
    /^\.+$/.test(input.repository.split("/")[1]) ||
    typeof input.mapId !== "string" ||
    !MAP_ID.test(input.mapId) ||
    !Number.isSafeInteger(input.issueNumber) ||
    input.issueNumber < 1 ||
    (input.token !== undefined && (typeof input.token !== "string" || !TOKEN.test(input.token))) ||
    typeof fetchImplementation !== "function"
  )
    throw new Error("Enter a valid repository, map, Issue number, and, if provided, GitHub token.");
  const repositoryUrl = `${API}/repos/${input.repository.split("/").map(encodeURIComponent).join("/")}`;
  async function readIssue(number: number): Promise<string> {
    let issue: unknown;
    try {
      const response = await fetchImplementation(`${repositoryUrl}/issues/${number}`, {
        method: "GET",
        headers: {
          Accept: "application/vnd.github+json",
          ...(input.token ? { Authorization: `Bearer ${input.token}` } : {}),
          "X-GitHub-Api-Version": "2022-11-28"
        },
        redirect: "error",
        signal: AbortSignal.timeout(15000)
      });
      issue = await readBoundedResponse(response);
    } catch {
      throw new Error("GitHub could not provide the requested Issue. Check access and try again.");
    }
    if (
      !object(issue) ||
      issue.number !== number ||
      issue.pull_request !== undefined ||
      (issue.state !== "open" && issue.state !== "closed") ||
      typeof issue.repository_url !== "string" ||
      issue.repository_url.toLowerCase() !== repositoryUrl.toLowerCase() ||
      typeof issue.title !== "string" ||
      typeof issue.body !== "string" ||
      !mapMatches(issue.title, issue.body, input.mapId)
    )
      throw new Error("The Issue does not identify the expected repository and map.");
    return issue.body;
  }
  const selectedBody = await readIssue(input.issueNumber);
  // Repository files take precedence over legacy Issue blocks. The API reads
  // only deterministic paths on the dedicated branch, never links from a body.
  // A 404 can mean either a missing branch or insufficient Contents access.
  // Keep older Issue drafts readable, but do not claim their freshness is known.
  let branchUnverified = false;
  const noteMissingBranch = () => {
    branchUnverified = true;
  };
  const storedDraft = await readReviewFile(input, fetchImplementation, "ai-draft.json", {
    allowMissingBranch: true,
    onMissingBranch: noteMissingBranch
  });
  const storedSubmission = await readReviewFile(input, fetchImplementation, "submission.json", {
    allowMissingBranch: true,
    onMissingBranch: noteMissingBranch
  });
  const currentSubmission = storedSubmission
    ? new TextEncoder().encode(storedSubmission.text)
    : undefined;
  if (currentSubmission) {
    const current = parseJson(currentSubmission);
    if (
      !object(current) ||
      current.format !== "map-georeference-review-submission" ||
      current.version !== "1.0" ||
      current.status !== "draft" ||
      current.mapId !== input.mapId ||
      current.issueNumber !== input.issueNumber
    )
      throw new Error("The repository's current submission does not match this map and Issue.");
  }
  if (storedDraft) {
    let bundle: unknown;
    try {
      bundle = JSON.parse(storedDraft.text);
    } catch {
      throw new Error("The repository's AI draft is not valid JSON.");
    }
    if (
      !object(bundle) ||
      bundle.format !== "map-georeference-ai-draft-bundle" ||
      bundle.version !== "1.0" ||
      bundle.mapId !== input.mapId ||
      bundle.issueNumber !== input.issueNumber ||
      !Number.isSafeInteger(bundle.draftNumber) ||
      (bundle.draftNumber as number) < 1 ||
      typeof bundle.sourceBase64 !== "string" ||
      typeof bundle.revisionBase64 !== "string"
    )
      throw new Error("The repository's AI draft does not match this map and Issue.");
    const original = decodeBase64(bundle.sourceBase64, 1200 * 1024);
    const revisionBytes = decodeBase64(bundle.revisionBase64, 1200 * 1024);
    const submission = parseJson(original);
    const revision = parseJson(revisionBytes);
    if (
      !object(submission) ||
      submission.format !== "map-georeference-review-submission" ||
      submission.version !== "1.0" ||
      submission.status !== "draft" ||
      submission.mapId !== input.mapId ||
      submission.issueNumber !== input.issueNumber ||
      !object(revision) ||
      revision.format !== "map-georeference-ai-revision" ||
      revision.version !== "1.0" ||
      revision.status !== "draft" ||
      revision.mapId !== input.mapId ||
      typeof revision.sourceSubmissionId !== "string" ||
      !SHA256.test(revision.sourceSubmissionId) ||
      revision.round !== submission.round ||
      (await hash(original)) !== revision.sourceSubmissionId
    )
      throw new Error("The repository's AI draft no longer matches its source submission.");
    // An initial Codex context deliberately has no human submission file yet.
    // Treat it as current only when the shared branch was checked and there is
    // no conflicting or ambiguous legacy submission on the Issue.
    let currentSubmissionMatches = currentSubmission
      ? (await hash(currentSubmission)) === revision.sourceSubmissionId
      : !branchUnverified && submission.origin === "codex-initial-context";
    if (
      currentSubmissionMatches &&
      !currentSubmission &&
      /<!--\s*georef-review-submission\s*:/i.test(selectedBody)
    ) {
      try {
        const legacySource = sourceBytes(selectedBody);
        currentSubmissionMatches = (await hash(legacySource)) === revision.sourceSubmissionId;
      } catch {
        currentSubmissionMatches = false;
      }
    }
    if (branchUnverified) currentSubmissionMatches = false;
    return {
      sourceBytes: original,
      revisionBytes,
      sourceIssueNumber: input.issueNumber,
      reviewIssueNumber: input.issueNumber,
      draftNumber: bundle.draftNumber as number,
      currentSubmissionMatches
    };
  }
  let reviewIssueNumber = input.issueNumber;
  let followupBody = selectedBody;
  let selectedSource: Uint8Array | undefined;
  // Do not fall back when any revision markers are present but malformed.
  if (!/<!--\s*georef-ai-revision(?:-bundle|-json-base64)\s*:/i.test(selectedBody)) {
    selectedSource = sourceBytes(selectedBody);
    reviewIssueNumber = linkedReviewIssue(selectedBody, input.repository, input.issueNumber);
    followupBody = await readIssue(reviewIssueNumber);
  }
  const bundle = revisionBundle(followupBody);
  const sameIssue = bundle.sourceIssueNumber === reviewIssueNumber;
  if (sameIssue && selectedSource)
    throw new Error("The linked review does not reference the selected source Issue.");
  if (selectedSource && bundle.sourceIssueNumber !== input.issueNumber)
    throw new Error("The linked review does not reference the selected source Issue.");
  const revision = parseJson(bundle.revisionBytes);
  if (
    !object(revision) ||
    revision.format !== "map-georeference-ai-revision" ||
    revision.version !== "1.0" ||
    revision.status !== "draft" ||
    revision.mapId !== input.mapId ||
    typeof revision.sourceSubmissionId !== "string" ||
    !SHA256.test(revision.sourceSubmissionId) ||
    (await hash(bundle.revisionBytes)) !== bundle.revisionSha256
  )
    throw new Error("The follow-up Issue's revision does not match its recorded identity.");
  const sameIssueSnapshot = sameIssue ? sameIssueDraft(selectedBody) : undefined;
  const original =
    selectedSource ??
    sameIssueSnapshot?.sourceBytes ??
    sourceBytes(await readIssue(bundle.sourceIssueNumber));
  const submission = parseJson(original);
  if (
    !object(submission) ||
    submission.format !== "map-georeference-review-submission" ||
    submission.version !== "1.0" ||
    submission.status !== "draft" ||
    submission.mapId !== input.mapId ||
    submission.issueNumber !== bundle.sourceIssueNumber ||
    submission.round !== revision.round ||
    (await hash(original)) !== revision.sourceSubmissionId
  )
    throw new Error("The source Issue's submission no longer matches the revision.");
  let currentSubmissionMatches: boolean | undefined;
  if (sameIssueSnapshot) {
    try {
      currentSubmissionMatches =
        (await hash(sourceBytes(selectedBody))) === revision.sourceSubmissionId;
    } catch {
      // Keep the verified draft inspectable, but never present it as current
      // if the active submission is missing or cannot be read unambiguously.
      currentSubmissionMatches = false;
    }
    if (currentSubmission)
      currentSubmissionMatches = (await hash(currentSubmission)) === revision.sourceSubmissionId;
    if (branchUnverified) currentSubmissionMatches = false;
  }
  return {
    sourceBytes: original,
    revisionBytes: bundle.revisionBytes,
    sourceIssueNumber: bundle.sourceIssueNumber,
    reviewIssueNumber,
    ...(sameIssueSnapshot
      ? { draftNumber: sameIssueSnapshot.draftNumber, currentSubmissionMatches }
      : branchUnverified
        ? { currentSubmissionMatches: false }
        : {})
  };
}
