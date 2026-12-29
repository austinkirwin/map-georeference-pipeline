import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { TextDecoder } from "node:util";
import { pathToFileURL } from "node:url";
import { inspectReviewSubmission } from "./inspect-review-submission.mjs";
import { prepareReviewIssue } from "./prepare-review-issue.mjs";
import { inspectIssue } from "./review-queue.mjs";
import { intakeReviewBaseUrl, intakeReviewUrl } from "./intake-review-url.mjs";
import { reviewQueueState } from "./review-queue-labels.mjs";

const START = "<!-- georef-ai-drafts:start -->";
const END = "<!-- georef-ai-drafts:end -->";
const SOURCE_START = "<!-- georef-ai-draft-source-base64:start -->";
const SOURCE_END = "<!-- georef-ai-draft-source-base64:end -->";
const ARCHIVE_START = "<!-- georef-ai-draft-archive:start -->";
const ARCHIVE_END = "<!-- georef-ai-draft-archive:end -->";
const REVISION_START = "<!-- georef-ai-revision-json-base64:start -->";
const REVISION_END = "<!-- georef-ai-revision-json-base64:end -->";
const MAX_BODY_BYTES = 60000;
const MAX_INPUT_BYTES = 1024 * 1024;
const MAX_BUNDLE_BYTES = 900 * 1024;
const REVIEW_BRANCH = "georeference-review-data";
const REPOSITORY = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9_.-]{1,100}$/;

function sha(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function encoded(bytes) {
  return Buffer.from(bytes).toString("base64");
}

function decode(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(value))
    throw new Error("The saved AI draft contains invalid base64.");
  const bytes = Buffer.from(value, "base64");
  if (!bytes.length || encoded(bytes) !== value || bytes.length > MAX_INPUT_BYTES)
    throw new Error("The saved AI draft is malformed or too large.");
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("The saved AI draft is not valid UTF-8.");
  }
  return bytes;
}

function oneSection(body, start, end, prefix) {
  const matches = [...body.matchAll(prefix)];
  if (matches.length !== 2 || body.split(start).length !== 2 || body.split(end).length !== 2)
    throw new Error("The Issue's AI draft section is missing, ambiguous, or malformed.");
  const from = body.indexOf(start);
  const to = body.indexOf(end);
  if (to < from + start.length) throw new Error("The Issue's AI draft section is out of order.");
  return { from, to: to + end.length, value: body.slice(from + start.length, to) };
}

function bytesIn(body, start, end, prefix) {
  const part = oneSection(body, start, end, prefix).value;
  const match = /^\n([A-Za-z0-9+/]+={0,2})\n$/.exec(part);
  if (!match) throw new Error("The Issue's AI draft section has invalid encoding.");
  return decode(match[1]);
}

function sourceAndRevision(record, expectedNumber, mapId, issueNumber) {
  if (
    !record ||
    typeof record !== "object" ||
    Array.isArray(record) ||
    Object.keys(record).sort().join(",") !== "number,revision,source" ||
    record.number !== expectedNumber
  )
    throw new Error("The AI draft archive is malformed or out of order.");
  const source = decode(record.source);
  const revision = decode(record.revision);
  const info = inspectReviewSubmission(source);
  if (info.mapId !== mapId || info.issueNumber !== issueNumber)
    throw new Error("An archived draft belongs to a different map or Issue.");
  prepareReviewIssue(source, revision);
  return { source, revision };
}

function renderDraft(number, source, revision, archive) {
  const generated = prepareReviewIssue(source, revision).body;
  const first = generated.indexOf("### Review context\n\n");
  const last = generated.indexOf("\n\nThis Issue contains the exact revision JSON", first);
  if (first < 0 || last < 0) throw new Error("Could not prepare a canonical AI review draft.");
  return [
    START,
    `<!-- georef-ai-draft-number:${number} -->`,
    `## AI review — draft ${number}`,
    "Unapproved AI-assisted draft; human review is required.",
    "",
    generated.slice(first, last),
    "",
    "<details><summary>Exact review submission used for this draft</summary>",
    "",
    SOURCE_START,
    encoded(source),
    SOURCE_END,
    "",
    "</details>",
    "",
    ...(archive === undefined
      ? []
      : [
          "<details><summary>Earlier AI drafts (machine-readable)</summary>",
          "",
          ARCHIVE_START,
          encoded(Buffer.from(JSON.stringify(archive), "utf8")),
          ARCHIVE_END,
          "",
          "</details>",
          ""
        ]),
    END
  ].join("\n");
}

// Only remove the exact outer envelope emitted by the old offline generator.
// Standalone bundles and free-form prose do not establish a safe deletion range.
function removeLegacyGeneratedReview(body, mapId, submissionBytes, legacySubmissionBytes) {
  if (!/<!--\s*georef-ai-revision(?:-bundle|-json-base64)\s*:/i.test(body)) return body;
  const prefix = `# AI-assisted georeference revision: ${mapId}\n\n### Map identifier\n\n${mapId}\n\n### Review context\n\n`;
  const footer =
    "Before creating this Issue, inspect all content for credentials, private data, accuracy and the audience's permission to see the coordinates and comments.";
  const from = body.indexOf(prefix);
  const end = body.indexOf(footer, from + prefix.length);
  if (
    from < 0 ||
    end < 0 ||
    body.indexOf(prefix, from + 1) !== -1 ||
    body.indexOf(footer, end + footer.length) !== -1
  )
    throw new Error("Legacy AI review boundaries are ambiguous; inspect the Issue manually.");
  const section = body.slice(from, end + footer.length);
  const bundle = oneSection(
    section,
    "<!-- georef-ai-revision-bundle:start -->",
    "<!-- georef-ai-revision-bundle:end -->",
    /<!--\s*georef-ai-revision-bundle\s*:/gi
  );
  const prior = bytesIn(
    section,
    REVISION_START,
    REVISION_END,
    /<!--\s*georef-ai-revision-json-base64\s*:/gi
  );
  let revision;
  try {
    revision = JSON.parse(prior.toString("utf8"));
  } catch {
    throw new Error("The legacy revision is not valid JSON.");
  }
  const hashMatch = /^\nsource-issue:([1-9][0-9]*)\nrevision-sha256:([a-f0-9]{64})\n/m.exec(
    bundle.value
  );
  if (
    !hashMatch ||
    hashMatch[2] !== sha(prior) ||
    revision?.format !== "map-georeference-ai-revision" ||
    revision.version !== "1.0" ||
    revision.status !== "draft" ||
    revision.mapId !== mapId ||
    !/^[a-f0-9]{64}$/.test(revision.sourceSubmissionId ?? "")
  )
    throw new Error("The legacy revision does not match its recorded identity.");
  const oldSource = legacySubmissionBytes ?? submissionBytes;
  if (sha(oldSource) !== revision.sourceSubmissionId)
    throw new Error(
      "The legacy review used a different submission. Supply its exact bytes with --legacy-submission, or inspect and remove the old review manually."
    );
  let canonical;
  try {
    canonical = prepareReviewIssue(oldSource, prior).body;
  } catch {
    throw new Error(
      "The legacy submission and revision do not form a valid review; inspect the Issue manually."
    );
  }
  if (canonical !== section)
    throw new Error(
      "The legacy review differs from its generated text; inspect it manually to preserve any human edits."
    );
  const bundleEnvelope = `<details><summary>Machine-readable revision draft</summary>\n\n${body.slice(from + bundle.from, from + bundle.to)}\n\n</details>`;
  if (
    !section.includes(bundleEnvelope) ||
    !section.includes(
      "This Issue contains the exact revision JSON, but not the original submission or historic image."
    )
  )
    throw new Error("The legacy AI review envelope is incomplete; inspect it manually.");
  const remaining = body.slice(0, from) + body.slice(end + footer.length);
  if (
    /<!--\s*georef-ai-(?:drafts|draft-number|draft-source-base64|draft-archive|revision-bundle|revision-json-base64)\s*:/i.test(
      remaining
    )
  )
    throw new Error("The Issue contains additional AI draft markers; inspect it manually.");
  return remaining;
}

/** Keep one trusted, map-specific link prominent without trusting Issue text as configuration. */
function ensureReviewHeader(body, issue, mapId, issueNumber, pickerUrl) {
  const repository = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)$/i.exec(
    issue?.repository_url ?? ""
  )?.[1];
  if (!repository || !REPOSITORY.test(repository) || /^\.+$/.test(repository.split("/")[1]))
    throw new Error("The Issue does not identify a valid GitHub repository for the review link.");
  const [owner, repo] = repository.split("/");
  const base = intakeReviewBaseUrl({ owner, repo, pickerUrl });
  if (base.fallbackUsed) throw new Error("The configured picker URL must be a valid HTTPS URL.");
  const credentialValue =
    /\b(?:github_pat_[A-Za-z0-9_]{10,}|gh[pousr]_[A-Za-z0-9_]{10,}|sk-[A-Za-z0-9_-]{12,})\b/i;
  let path;
  try {
    path = decodeURIComponent(base.url.pathname);
  } catch {
    throw new Error("The configured picker URL has invalid path encoding.");
  }
  if (
    credentialValue.test(path) ||
    [...base.url.searchParams].some(
      ([key, value]) =>
        /(?:token|secret|password|passphrase|credential|authorization|apikey|accesskey|privatekey|clientkey|^key$)/i.test(
          key.replace(/[^a-z0-9]/gi, "")
        ) || credentialValue.test(value)
    )
  )
    throw new Error("The picker URL must not contain credentials or credential-like parameters.");
  const expected = new URL(intakeReviewUrl(base.url, mapId, issueNumber));
  const header = `## [Open Review Page](${expected.href.replaceAll(")", "%29")})`;
  const pattern = /^## \[Open Review Page\]\(([^\r\n]*)\)[ \t]*(?:\r?\n|$)/gm;
  const protectedSections = [
    ["<!-- georef-review-submission:start -->", "<!-- georef-review-submission:end -->"],
    [START, END]
  ];
  const matches = [...body.matchAll(pattern)].filter(({ index }) => {
    const before = body.slice(0, index);
    return !protectedSections.some(
      ([start, end]) => before.lastIndexOf(start) > before.lastIndexOf(end)
    );
  });
  if (matches.length > 1)
    throw new Error("The Issue has multiple Open Review Page headers; inspect them manually.");
  if (matches.length) {
    let existing;
    try {
      existing = new URL(matches[0][1]);
    } catch {
      throw new Error("The existing Open Review Page link is invalid; inspect it manually.");
    }
    const sortedParams = (url) =>
      [...url.searchParams.entries()].sort(
        ([a, av], [b, bv]) => a.localeCompare(b) || av.localeCompare(bv)
      );
    if (
      existing.protocol !== "https:" ||
      existing.username ||
      existing.password ||
      existing.hash ||
      existing.origin !== expected.origin ||
      existing.pathname !== expected.pathname ||
      JSON.stringify(sortedParams(existing)) !== JSON.stringify(sortedParams(expected))
    )
      throw new Error(
        "The existing Open Review Page link does not match the trusted picker, map and Issue; inspect it or provide --picker-url."
      );
    if (matches[0].index === 0 && body.startsWith(`${header}\n\n`)) return body;
    body = body.slice(0, matches[0].index) + body.slice(matches[0].index + matches[0][0].length);
  }
  return `${header}\n\n${body.replace(/^(?:\r?\n)+/, "")}`;
}

function withReviewHeader(body, issue, mapId, issueNumber, pickerUrl) {
  const next = ensureReviewHeader(body, issue, mapId, issueNumber, pickerUrl);
  if (Buffer.byteLength(next, "utf8") > MAX_BODY_BYTES)
    throw new Error(
      "The Issue description would exceed 60 KB; preserve history in an authorized external archive before continuing."
    );
  return next;
}

/** Construct an idempotent replacement of the machine-owned AI section only. */
export function prepareSameIssueReview({
  issue,
  issueNumber,
  submissionBytes,
  revisionBytes,
  pickerUrl,
  legacySubmissionBytes
}) {
  const info = inspectReviewSubmission(submissionBytes);
  if (!Number.isSafeInteger(issueNumber) || issueNumber < 1 || info.issueNumber !== issueNumber)
    throw new Error("The review submission identifies a different Issue.");
  const originalBody = issue.body;
  if (typeof originalBody !== "string") throw new Error("The Issue body is missing.");
  const source = JSON.parse(submissionBytes.toString("utf8"));
  let bodyWithSource = originalBody;
  if (
    source.origin === "codex-initial-context" &&
    !/<!--\s*georef-review-submission(?:-json-base64)?\s*:/i.test(originalBody)
  ) {
    if (reviewQueueState(issue.labels) !== "queued" || /<!--\s*georef-ai-/i.test(originalBody))
      throw new Error(
        "An initial AI context can only be added to a queued Issue with no existing AI draft."
      );
    bodyWithSource += `\n\n<!-- georef-review-submission:start -->\n### Initial AI context\n\nThis context was created for Codex's first draft; it is not a human submission.\n\n<!-- georef-review-submission-json-base64:start -->\n${encoded(submissionBytes)}\n<!-- georef-review-submission-json-base64:end -->\n<!-- georef-review-submission:end -->`;
  }
  const hasOuter = /<!--\s*georef-ai-drafts\s*:/i.test(originalBody);
  const body = hasOuter
    ? bodyWithSource
    : removeLegacyGeneratedReview(
        bodyWithSource,
        info.mapId,
        submissionBytes,
        legacySubmissionBytes
      );
  let outside = body;
  if (hasOuter) {
    const section = oneSection(body, START, END, /<!--\s*georef-ai-drafts\s*:/gi);
    outside = body.slice(0, section.from) + body.slice(section.to);
  }
  const humanSubmission = oneSection(
    outside,
    "<!-- georef-review-submission:start -->",
    "<!-- georef-review-submission:end -->",
    /<!--\s*georef-review-submission\s*:/gi
  );
  outside = outside.slice(0, humanSubmission.from) + outside.slice(humanSubmission.to);
  if (
    /^#{2,4}\s+(?:AI findings for review|AI review findings|Findings for the reviewer)\s*$/im.test(
      outside
    )
  )
    throw new Error(
      "The Issue has AI findings outside the managed draft; inspect their boundaries manually before updating."
    );
  const inspected = inspectIssue(
    { issue: () => ({ ...issue, body }), comments: () => [], canonicalMapReady: () => true },
    issueNumber,
    info.mapId
  );
  if (!inspected.submission || !inspected.submission.bytes.equals(submissionBytes))
    throw new Error("The Issue's current review submission does not match the reviewed bytes.");
  prepareReviewIssue(submissionBytes, revisionBytes);
  if (Buffer.byteLength(originalBody, "utf8") > MAX_BODY_BYTES)
    throw new Error("The Issue description exceeds the 60 KB limit.");

  const hasDraftMarkers = /<!--\s*georef-ai-drafts\s*:/i.test(body);
  let number = 1;
  let archive;
  let before = body;
  let after = "";
  if (hasDraftMarkers) {
    const outer = oneSection(body, START, END, /<!--\s*georef-ai-drafts\s*:/gi);
    const section = body.slice(outer.from, outer.to);
    const numbers = [...body.matchAll(/<!--\s*georef-ai-draft-number\s*:\s*([^>]*?)\s*-->/gi)];
    const match = /^<!-- georef-ai-draft-number:([1-9][0-9]{0,3}) -->$/.exec(numbers[0]?.[0] ?? "");
    if (numbers.length !== 1 || !match || !section.includes(match[0]))
      throw new Error("The AI draft number is malformed or ambiguous.");
    number = Number(match[1]);
    const priorSource = bytesIn(
      body,
      SOURCE_START,
      SOURCE_END,
      /<!--\s*georef-ai-draft-source-base64\s*:/gi
    );
    const bundle = oneSection(
      body,
      "<!-- georef-ai-revision-bundle:start -->",
      "<!-- georef-ai-revision-bundle:end -->",
      /<!--\s*georef-ai-revision-bundle\s*:/gi
    );
    if (bundle.from < outer.from || bundle.to > outer.to)
      throw new Error("The AI revision bundle is outside its draft section.");
    const priorRevision = bytesIn(
      body,
      REVISION_START,
      REVISION_END,
      /<!--\s*georef-ai-revision-json-base64\s*:/gi
    );
    let archived = [];
    if (/<!--\s*georef-ai-draft-archive\s*:/i.test(body)) {
      const archivedBytes = bytesIn(
        body,
        ARCHIVE_START,
        ARCHIVE_END,
        /<!--\s*georef-ai-draft-archive\s*:/gi
      );
      try {
        archive = JSON.parse(archivedBytes.toString("utf8"));
      } catch {
        throw new Error("The AI draft archive is not valid JSON.");
      }
      if (
        !Array.isArray(archive) ||
        encoded(Buffer.from(JSON.stringify(archive), "utf8")) !== encoded(archivedBytes) ||
        archive.length !== number - 1
      )
        throw new Error("The AI draft archive is malformed or inconsistent with its count.");
      archived = archive.map((item, index) =>
        sourceAndRevision(item, index + 1, info.mapId, issueNumber)
      );
    }
    sourceAndRevision(
      { number, source: encoded(priorSource), revision: encoded(priorRevision) },
      number,
      info.mapId,
      issueNumber
    );
    const previousHashes = [...archived.map((item) => sha(item.revision)), sha(priorRevision)];
    if (new Set(previousHashes).size !== previousHashes.length)
      throw new Error("The AI draft archive contains duplicate revisions.");
    if (renderDraft(number, priorSource, priorRevision, archive) !== section)
      throw new Error("The saved AI draft section was modified; preserve and inspect it manually.");
    if (sha(priorRevision) === sha(revisionBytes)) {
      if (!priorSource.equals(submissionBytes))
        throw new Error("The revision does not match the original source.");
      const cleaned =
        body.slice(0, outer.from) +
        renderDraft(number, priorSource, priorRevision) +
        body.slice(outer.to);
      const withHeader = withReviewHeader(cleaned, issue, info.mapId, issueNumber, pickerUrl);
      return { body: withHeader, draftNumber: number, unchanged: withHeader === originalBody };
    }
    if (number >= 9999) throw new Error("The Issue has reached its AI draft count limit.");
    number += 1;
    before = body.slice(0, outer.from);
    after = body.slice(outer.to);
  } else if (
    /<!--\s*georef-ai-(?:drafts|draft-number|draft-source-base64|draft-archive|revision-bundle|revision-json-base64)\s*:/i.test(
      body
    )
  ) {
    throw new Error(
      "The Issue already has legacy or malformed AI draft data; inspect it manually."
    );
  }
  const draft = renderDraft(number, submissionBytes, revisionBytes);
  const next = withReviewHeader(
    `${before}${hasDraftMarkers || !before ? "" : "\n\n"}${draft}${after}`,
    issue,
    info.mapId,
    issueNumber,
    pickerUrl
  );
  return { body: next, draftNumber: number, unchanged: false };
}

function readInput(path) {
  if (statSync(path).size > MAX_INPUT_BYTES) throw new Error("Input file exceeds 1 MiB.");
  const bytes = readFileSync(path);
  if (!bytes.length || bytes.length > MAX_INPUT_BYTES)
    throw new Error("Input file is empty or too large.");
  return bytes;
}

function gh(args, input) {
  try {
    return execFileSync("gh", args, {
      encoding: "utf8",
      input,
      timeout: 30000,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true
    });
  } catch {
    throw new Error(
      "GitHub CLI request failed. If writing was attempted, check the Issue before retrying."
    );
  }
}

function readIssue(repository, number) {
  const path = `/repos/${repository}/issues/${number}`;
  let issue;
  try {
    issue = JSON.parse(
      gh(["api", "--method", "GET", "-H", "Accept: application/vnd.github+json", path])
    );
  } catch {
    throw new Error("Could not read the requested GitHub Issue.");
  }
  if (
    issue?.repository_url?.toLowerCase() !==
    `https://api.github.com/repos/${repository}`.toLowerCase()
  )
    throw new Error("The response does not identify the expected repository.");
  return issue;
}

function readReviewRepositoryFile(repository, mapId, number, filename) {
  if (
    !/^[a-z0-9][a-z0-9-]{1,80}$/.test(mapId) ||
    !["submission.json", "ai-draft.json"].includes(filename)
  )
    throw new Error("Invalid review file path.");
  const path = `/repos/${repository}/contents/reviews/${mapId}/issues/${number}/${filename}?ref=${REVIEW_BRANCH}`;
  let result;
  try {
    result = execFileSync(
      "gh",
      ["api", "--method", "GET", "-H", "Accept: application/vnd.github+json", path],
      {
        encoding: "utf8",
        timeout: 30000,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"]
      }
    );
  } catch (error) {
    if (/\bHTTP 404\b/.test(String(error.stderr ?? ""))) return undefined;
    throw new Error(
      "Could not read the repository review file. Check GitHub access before retrying."
    );
  }
  let file;
  try {
    file = JSON.parse(result);
  } catch {
    throw new Error("GitHub returned an invalid review file.");
  }
  if (
    file?.type !== "file" ||
    file.encoding !== "base64" ||
    typeof file.content !== "string" ||
    !/^[a-f0-9]{40}$/i.test(file.sha ?? "")
  )
    throw new Error("GitHub returned an invalid review file.");
  const content = file.content.replace(/\s/g, "");
  const bytes = decode(content);
  if (bytes.length > MAX_BUNDLE_BYTES || file.size !== bytes.length)
    throw new Error("The repository review file is too large or incomplete.");
  return { sha: file.sha, bytes };
}

function reviewBranchAccessible(repository) {
  let result;
  try {
    result = execFileSync(
      "gh",
      [
        "api",
        "--method",
        "GET",
        "-H",
        "Accept: application/vnd.github+json",
        `/repos/${repository}/branches/${REVIEW_BRANCH}`
      ],
      {
        encoding: "utf8",
        timeout: 30000,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"]
      }
    );
  } catch (error) {
    if (/\bHTTP 404\b/.test(String(error.stderr ?? ""))) return false;
    throw new Error(
      "Could not check the review data branch. Verify GitHub access before retrying."
    );
  }
  let branch;
  try {
    branch = JSON.parse(result);
  } catch {
    throw new Error("GitHub returned invalid review branch data.");
  }
  if (branch?.name !== REVIEW_BRANCH || !/^[a-f0-9]{40}$/i.test(branch?.commit?.sha ?? ""))
    throw new Error("GitHub returned invalid review branch data.");
  return true;
}

/** A 404 can indicate lack of access; initial context may only fall back after
 * the data branch was independently verified as accessible. */
export function requireLegacyReviewConsent({ initialContext, branchAccessible, legacyIssueBody }) {
  if (legacyIssueBody) return;
  if (!branchAccessible)
    throw new Error(
      "The review data branch is missing or inaccessible. Verify access and current data; use --legacy-issue-body only after confirming the Issue submission is current."
    );
  if (!initialContext)
    throw new Error(
      "No repository submission was found. Verify current data; to deliberately use an older Issue-body submission, pass --legacy-issue-body."
    );
}

/** Select a storage destination without silently falling back to an old Issue. */
export function reviewPublicationMode({
  initialContext,
  branchAccessible,
  legacyIssueBody,
  hasSubmission
}) {
  if (hasSubmission || (initialContext && branchAccessible && !legacyIssueBody))
    return "repository";
  requireLegacyReviewConsent({ initialContext, branchAccessible, legacyIssueBody });
  return "legacy";
}

/** GitHub stores file and Issue in separate writes; any partial success is reported. */
export function publishRepositoryReview({
  issueNumber,
  submissionBytes,
  revisionBytes,
  pickerUrl,
  readIssue: read,
  readSubmission,
  readDraft,
  writeDraft,
  writeIssue
}) {
  const initialContext =
    JSON.parse(submissionBytes.toString("utf8")).origin === "codex-initial-context";
  const issue = read();
  const source = readSubmission();
  if (
    (initialContext && source) ||
    (!initialContext && (!source || !source.bytes.equals(submissionBytes)))
  )
    throw new Error("The repository submission changed; retrieve and review its current bytes.");
  const oldFile = readDraft();
  let priorBundle;
  if (oldFile) {
    try {
      priorBundle = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(oldFile.bytes));
    } catch {
      throw new Error("The repository AI draft is invalid JSON.");
    }
  }
  const draft = prepareRepositoryReview({
    issue,
    issueNumber,
    submissionBytes,
    revisionBytes,
    priorBundle,
    pickerUrl
  });
  const latest = read();
  const latestSource = readSubmission();
  const latestDraft = readDraft();
  if (
    latest.body !== issue.body ||
    latest.updated_at !== issue.updated_at ||
    latest.state !== issue.state ||
    (initialContext ? Boolean(latestSource) : !latestSource || latestSource.sha !== source.sha) ||
    (latestDraft?.sha ?? null) !== (oldFile?.sha ?? null)
  )
    throw new Error(
      "The Issue or repository review changed during preparation; no update was attempted."
    );
  const needsFile = !oldFile || !oldFile.bytes.equals(draft.bytes);
  if (needsFile) {
    try {
      writeDraft(draft.bytes, oldFile?.sha);
    } catch {
      throw new Error(
        "The AI draft write could not be confirmed. Check the repository before retrying."
      );
    }
    const saved = readDraft();
    if (!saved || !saved.bytes.equals(draft.bytes))
      throw new Error(
        "The AI draft write could not be confirmed. Check the repository before retrying."
      );
  }
  if (draft.body !== issue.body) {
    // An Issue has no CAS. Re-read after the file commit to narrow the race.
    const before = read();
    if (
      before.body !== issue.body ||
      before.updated_at !== issue.updated_at ||
      before.state !== issue.state
    )
      throw new Error(
        "The AI draft was saved, but the Issue changed before legacy content could be removed. Inspect both before retrying."
      );
    try {
      const saved = writeIssue(draft.body);
      if (saved?.number !== issueNumber || saved.body !== draft.body || read().body !== draft.body)
        throw new Error();
    } catch {
      throw new Error(
        "The AI draft was saved, but the Issue update could not be confirmed. Inspect both before retrying."
      );
    }
  }
  const confirmedSource = readSubmission();
  if (
    initialContext
      ? Boolean(confirmedSource)
      : !confirmedSource || confirmedSource.sha !== source.sha
  )
    throw new Error(
      "The AI draft was saved, but the submission changed during publication; it is stale and needs another review."
    );
  return { ...draft, unchanged: !needsFile && draft.body === issue.body };
}

/** GitHub does not provide an atomic Issue-body compare-and-set; the second
 * read detects changes before writing, but cannot eliminate a later race. */
export function publishSameIssueReview({
  issueNumber,
  submissionBytes,
  revisionBytes,
  pickerUrl,
  legacySubmissionBytes,
  read,
  write
}) {
  const issue = read();
  if (typeof issue?.updated_at !== "string")
    throw new Error("The Issue update time is unavailable.");
  const draft = prepareSameIssueReview({
    issue,
    issueNumber,
    submissionBytes,
    revisionBytes,
    pickerUrl,
    legacySubmissionBytes
  });
  if (draft.unchanged) return draft;
  const latest = read();
  if (
    latest.body !== issue.body ||
    latest.updated_at !== issue.updated_at ||
    latest.state !== issue.state
  )
    throw new Error(
      "The Issue changed during preparation; no update was attempted. Retry with its current submission."
    );
  let response;
  try {
    response = write(draft.body);
  } catch {
    throw new Error("Issue update could not be confirmed. Check the Issue before retrying.");
  }
  if (response?.number !== issueNumber || response.body !== draft.body)
    throw new Error("Issue update could not be confirmed. Check the Issue before retrying.");
  let confirmed;
  try {
    confirmed = read();
  } catch {
    throw new Error("Issue update could not be confirmed. Check the Issue before retrying.");
  }
  if (confirmed.number !== issueNumber || confirmed.body !== draft.body)
    throw new Error("Issue update could not be confirmed. Check the Issue before retrying.");
  return draft;
}

/** Prepare the branch bundle and safely remove a canonical legacy AI block.
 * The caller must verify the Issue and current submission again before writes. */
export function prepareRepositoryReview({
  issue,
  issueNumber,
  submissionBytes,
  revisionBytes,
  priorBundle,
  pickerUrl
}) {
  const info = inspectReviewSubmission(submissionBytes);
  if (info.issueNumber !== issueNumber || issue?.number !== issueNumber || issue.state !== "open")
    throw new Error("The review submission does not match an open Issue.");
  const initialContext =
    JSON.parse(submissionBytes.toString("utf8")).origin === "codex-initial-context";
  const initialRetry =
    initialContext &&
    reviewQueueState(issue.labels) === "needs-review" &&
    priorBundle?.sourceBase64 === encoded(submissionBytes) &&
    priorBundle?.revisionBase64 === encoded(revisionBytes);
  if (
    initialContext &&
    ((!initialRetry && reviewQueueState(issue.labels) !== "queued") ||
      /<!--\s*georef-review-submission(?:-json-base64)?\s*:/i.test(issue.body ?? ""))
  )
    throw new Error(
      "An initial AI draft requires a queued Issue without a human or legacy submission."
    );
  const inspected = inspectIssue(
    {
      issue: () => issue,
      comments: () => [],
      ...(initialContext && !initialRetry
        ? { canonicalMapReady: () => true }
        : { repositorySubmission: () => ({ bytes: submissionBytes, inspection: info }) })
    },
    issueNumber,
    info.mapId
  );
  if (
    initialContext && !initialRetry
      ? !inspected.initialDraft
      : !inspected.submission?.bytes.equals(submissionBytes)
  )
    throw new Error("The repository submission does not match this Issue.");
  prepareReviewIssue(submissionBytes, revisionBytes, { repositoryData: true });
  let body = issue.body;
  let number = 0;
  let previousSource;
  let previousRevision;
  if (/<!--\s*georef-ai-drafts\s*:/i.test(body)) {
    const outer = oneSection(body, START, END, /<!--\s*georef-ai-drafts\s*:/gi);
    const section = body.slice(outer.from, outer.to);
    const numbers = [...body.matchAll(/<!--\s*georef-ai-draft-number\s*:\s*([^>]*?)\s*-->/gi)];
    const match = /^<!-- georef-ai-draft-number:([1-9][0-9]{0,3}) -->$/.exec(numbers[0]?.[0] ?? "");
    if (numbers.length !== 1 || !match || !section.includes(match[0]))
      throw new Error("The legacy AI draft number is ambiguous; inspect the Issue manually.");
    number = Number(match[1]);
    previousSource = bytesIn(
      body,
      SOURCE_START,
      SOURCE_END,
      /<!--\s*georef-ai-draft-source-base64\s*:/gi
    );
    previousRevision = bytesIn(
      body,
      REVISION_START,
      REVISION_END,
      /<!--\s*georef-ai-revision-json-base64\s*:/gi
    );
    let archive;
    if (/<!--\s*georef-ai-draft-archive\s*:/i.test(body)) {
      const archiveBytes = bytesIn(
        body,
        ARCHIVE_START,
        ARCHIVE_END,
        /<!--\s*georef-ai-draft-archive\s*:/gi
      );
      try {
        archive = JSON.parse(archiveBytes.toString("utf8"));
      } catch {
        throw new Error("The legacy AI archive is malformed.");
      }
      if (
        !Array.isArray(archive) ||
        archive.length !== number - 1 ||
        encoded(Buffer.from(JSON.stringify(archive))) !== encoded(archiveBytes)
      )
        throw new Error("The legacy AI archive is inconsistent.");
      archive.forEach((item, index) => sourceAndRevision(item, index + 1, info.mapId, issueNumber));
    }
    sourceAndRevision(
      { number, source: encoded(previousSource), revision: encoded(previousRevision) },
      number,
      info.mapId,
      issueNumber
    );
    if (renderDraft(number, previousSource, previousRevision, archive) !== section)
      throw new Error("The legacy AI draft was edited; inspect it manually before migration.");
    body = body.slice(0, outer.from) + body.slice(outer.to);
  }
  if (
    /<!--\s*georef-ai-/i.test(body) ||
    /^#{2,4}\s+(?:AI findings for review|AI review findings|Findings for the reviewer)\s*$/im.test(
      body
    )
  )
    throw new Error("The Issue contains unmanaged AI findings; inspect them before publishing.");
  if (priorBundle) {
    if (
      priorBundle.format !== "map-georeference-ai-draft-bundle" ||
      priorBundle.version !== "1.0" ||
      priorBundle.mapId !== info.mapId ||
      priorBundle.issueNumber !== issueNumber ||
      !Number.isSafeInteger(priorBundle.draftNumber) ||
      priorBundle.draftNumber < 1 ||
      priorBundle.draftNumber > 9999
    )
      throw new Error("The stored AI draft is malformed or belongs to another Issue.");
    const oldSource = decode(priorBundle.sourceBase64);
    const oldRevision = decode(priorBundle.revisionBase64);
    const oldInfo = inspectReviewSubmission(oldSource);
    if (oldInfo.mapId !== info.mapId || oldInfo.issueNumber !== issueNumber)
      throw new Error("The stored AI draft identifies another map or Issue.");
    prepareReviewIssue(oldSource, oldRevision, { repositoryData: true });
    if (number && priorBundle.draftNumber < number)
      throw new Error("The Issue and repository AI draft counts conflict.");
    number = priorBundle.draftNumber;
    previousSource = oldSource;
    previousRevision = oldRevision;
  }
  const unchanged =
    previousRevision?.equals(revisionBytes) && previousSource?.equals(submissionBytes);
  if (!unchanged) number++;
  if (number > 9999) throw new Error("The Issue has reached its AI draft count limit.");
  const bundle = {
    format: "map-georeference-ai-draft-bundle",
    version: "1.0",
    mapId: info.mapId,
    issueNumber,
    draftNumber: number,
    sourceBase64: encoded(submissionBytes),
    revisionBase64: encoded(revisionBytes)
  };
  const bytes = Buffer.from(JSON.stringify(bundle, null, 2), "utf8");
  if (bytes.length > MAX_BUNDLE_BYTES)
    throw new Error("The AI draft exceeds the 900 KiB repository file limit.");
  body = ensureReviewHeader(body, issue, info.mapId, issueNumber, pickerUrl);
  if (body !== issue.body && Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES)
    throw new Error("The Issue description exceeds 60 KB.");
  return { bundle, bytes, body, draftNumber: number, unchanged: Boolean(unchanged) };
}

function parseArgs(args) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (key === "--apply" && options.apply === undefined) options.apply = true;
    else if (key === "--legacy-issue-body" && options.legacyIssueBody === undefined)
      options.legacyIssueBody = true;
    else if (
      [
        "--repo",
        "--issue",
        "--submission",
        "--revision",
        "--out",
        "--picker-url",
        "--legacy-submission"
      ].includes(key) &&
      options[key] === undefined &&
      args[i + 1] &&
      !args[i + 1].startsWith("--")
    )
      options[key] = args[++i];
    else throw new Error("Invalid arguments.");
  }
  if (
    !REPOSITORY.test(options["--repo"] ?? "") ||
    /^\.+$/.test(options["--repo"].split("/")[1]) ||
    !/^[1-9][0-9]*$/.test(options["--issue"] ?? "") ||
    !Number.isSafeInteger(Number(options["--issue"])) ||
    !options["--submission"] ||
    !options["--revision"] ||
    (options.apply && options["--out"])
  )
    throw new Error(
      "Usage: node scripts/update-review-issue.mjs --repo OWNER/REPO --issue NUMBER --submission FILE --revision FILE [--legacy-issue-body] [--legacy-submission FILE] [--picker-url URL] [--out FILE | --apply]"
    );
  return options;
}

function main(args) {
  const options = parseArgs(args);
  const repo = options["--repo"];
  const number = Number(options["--issue"]);
  const source = readInput(options["--submission"]);
  const revision = readInput(options["--revision"]);
  const legacySubmissionBytes = options["--legacy-submission"]
    ? readInput(options["--legacy-submission"])
    : undefined;
  const pickerUrl =
    options["--picker-url"] ??
    (process.env.PICKER_REVIEW_URL?.trim() || process.env.PAGES_REVIEW_URL?.trim());
  const info = inspectReviewSubmission(source);
  const initialContext = JSON.parse(source.toString("utf8")).origin === "codex-initial-context";
  const currentFile = readReviewRepositoryFile(repo, info.mapId, number, "submission.json");
  const branchAccessible = currentFile
    ? true
    : options.legacyIssueBody
      ? false
      : reviewBranchAccessible(repo);
  const mode = reviewPublicationMode({
    initialContext,
    branchAccessible,
    legacyIssueBody: Boolean(options.legacyIssueBody),
    hasSubmission: Boolean(currentFile)
  });
  if (mode === "repository") {
    if ((initialContext && currentFile) || (currentFile && !currentFile.bytes.equals(source)))
      throw new Error("The repository submission changed; retrieve and review its current bytes.");
    const read = () => readIssue(repo, number);
    const readSubmission = () =>
      readReviewRepositoryFile(repo, info.mapId, number, "submission.json");
    const readDraft = () => readReviewRepositoryFile(repo, info.mapId, number, "ai-draft.json");
    if (!options.apply) {
      const issue = read();
      const file = readDraft();
      let priorBundle;
      if (file) {
        try {
          priorBundle = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(file.bytes));
        } catch {
          throw new Error("The repository AI draft is invalid JSON.");
        }
      }
      const draft = prepareRepositoryReview({
        issue,
        issueNumber: number,
        submissionBytes: source,
        revisionBytes: revision,
        priorBundle,
        pickerUrl
      });
      if (options["--out"]) writeFileSync(options["--out"], draft.bytes, { flag: "wx" });
      else process.stdout.write(draft.bytes.toString("utf8") + "\n");
      process.stderr.write(
        `Prepared repository AI draft ${draft.draftNumber}; no GitHub data was changed.\n`
      );
      return;
    }
    const draftPath = `/repos/${repo}/contents/reviews/${info.mapId}/issues/${number}/ai-draft.json`;
    const issuePath = `/repos/${repo}/issues/${number}`;
    const draft = publishRepositoryReview({
      issueNumber: number,
      submissionBytes: source,
      revisionBytes: revision,
      pickerUrl,
      readIssue: read,
      readSubmission,
      readDraft,
      writeDraft: (bytes, sha) =>
        gh(
          [
            "api",
            "--method",
            "PUT",
            "-H",
            "Accept: application/vnd.github+json",
            draftPath,
            "--input",
            "-"
          ],
          JSON.stringify({
            message: `Save AI review for ${info.mapId} #${number}`,
            content: encoded(bytes),
            branch: REVIEW_BRANCH,
            ...(sha ? { sha } : {})
          })
        ),
      writeIssue: (body) =>
        JSON.parse(
          gh(
            [
              "api",
              "--method",
              "PATCH",
              "-H",
              "Accept: application/vnd.github+json",
              issuePath,
              "--input",
              "-"
            ],
            JSON.stringify({ body })
          )
        )
    });
    process.stdout.write(
      `AI draft ${draft.draftNumber} ${draft.unchanged ? "is already present" : "saved in the repository"} for Issue #${number}. The Issue remains open; update its review label separately.\n`
    );
    return;
  }
  process.stderr.write(
    "No repository submission was found; using the legacy Issue-body workflow.\n"
  );
  if (!options.apply) {
    const issue = readIssue(repo, number);
    const draft = prepareSameIssueReview({
      issue,
      issueNumber: number,
      submissionBytes: source,
      revisionBytes: revision,
      pickerUrl,
      legacySubmissionBytes
    });
    if (options["--out"])
      writeFileSync(options["--out"], draft.body, { encoding: "utf8", flag: "wx" });
    else process.stdout.write(draft.body + "\n");
    process.stderr.write(
      `Prepared AI draft ${draft.draftNumber}${draft.unchanged ? " (already present)" : ""}; no Issue was changed.\n`
    );
    return;
  }
  const path = `/repos/${repo}/issues/${number}`;
  const draft = publishSameIssueReview({
    issueNumber: number,
    submissionBytes: source,
    revisionBytes: revision,
    pickerUrl,
    legacySubmissionBytes,
    read: () => readIssue(repo, number),
    write: (body) =>
      JSON.parse(
        gh(
          [
            "api",
            "--method",
            "PATCH",
            "-H",
            "Accept: application/vnd.github+json",
            path,
            "--input",
            "-"
          ],
          JSON.stringify({ body })
        )
      )
  });
  if (draft.unchanged) {
    process.stdout.write(
      `AI draft ${draft.draftNumber} is already present on Issue #${number}; no change made.\n`
    );
    return;
  }
  process.stdout.write(
    `AI draft ${draft.draftNumber} saved on Issue #${number}. The Issue remains open; update its review label separately.\n`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`Could not update review Issue: ${error.message}\n`);
    process.exitCode = 1;
  }
}
