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
    "<details><summary>Earlier AI drafts (machine-readable)</summary>",
    "",
    ARCHIVE_START,
    encoded(Buffer.from(JSON.stringify(archive), "utf8")),
    ARCHIVE_END,
    "",
    "</details>",
    END
  ].join("\n");
}

/** Construct an idempotent replacement of the machine-owned AI section only. */
export function prepareSameIssueReview({ issue, issueNumber, submissionBytes, revisionBytes }) {
  const info = inspectReviewSubmission(submissionBytes);
  if (!Number.isSafeInteger(issueNumber) || issueNumber < 1 || info.issueNumber !== issueNumber)
    throw new Error("The review submission identifies a different Issue.");
  const inspected = inspectIssue(
    { issue: () => issue, comments: () => [] },
    issueNumber,
    info.mapId
  );
  if (!inspected.submission || !inspected.submission.bytes.equals(submissionBytes))
    throw new Error("The Issue's current review submission does not match the reviewed bytes.");
  prepareReviewIssue(submissionBytes, revisionBytes);
  const body = issue.body;
  if (Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES)
    throw new Error("The Issue description exceeds the 60 KB limit.");

  const hasDraftMarkers = /<!--\s*georef-ai-drafts\s*:/i.test(body);
  let number = 1;
  let archive = [];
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
    const archived = archive.map((item, index) =>
      sourceAndRevision(item, index + 1, info.mapId, issueNumber)
    );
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
      return { body, draftNumber: number, unchanged: true };
    }
    if (archived.some((item) => sha(item.revision) === sha(revisionBytes)))
      throw new Error("This revision is already present in the AI draft history.");
    if (number >= 9999) throw new Error("The Issue has reached its AI draft count limit.");
    archive = [
      ...archive,
      { number, source: encoded(priorSource), revision: encoded(priorRevision) }
    ];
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
  const draft = renderDraft(number, submissionBytes, revisionBytes, archive);
  const next = `${before}${hasDraftMarkers || !before ? "" : "\n\n"}${draft}${after}`;
  if (Buffer.byteLength(next, "utf8") > MAX_BODY_BYTES)
    throw new Error(
      "The Issue description would exceed 60 KB; preserve history in an authorized external archive before continuing."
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
      maxBuffer: 1024 * 1024,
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

/** GitHub does not provide an atomic Issue-body compare-and-set; the second
 * read detects changes before writing, but cannot eliminate a later race. */
export function publishSameIssueReview({
  issueNumber,
  submissionBytes,
  revisionBytes,
  read,
  write
}) {
  const issue = read();
  if (typeof issue?.updated_at !== "string")
    throw new Error("The Issue update time is unavailable.");
  const draft = prepareSameIssueReview({ issue, issueNumber, submissionBytes, revisionBytes });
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

function parseArgs(args) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (key === "--apply" && options.apply === undefined) options.apply = true;
    else if (
      ["--repo", "--issue", "--submission", "--revision", "--out"].includes(key) &&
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
      "Usage: node scripts/update-review-issue.mjs --repo OWNER/REPO --issue NUMBER --submission FILE --revision FILE [--out FILE | --apply]"
    );
  return options;
}

function main(args) {
  const options = parseArgs(args);
  const repo = options["--repo"];
  const number = Number(options["--issue"]);
  const source = readInput(options["--submission"]);
  const revision = readInput(options["--revision"]);
  if (!options.apply) {
    const issue = readIssue(repo, number);
    const draft = prepareSameIssueReview({
      issue,
      issueNumber: number,
      submissionBytes: source,
      revisionBytes: revision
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
