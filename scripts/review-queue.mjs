import { execFileSync } from "node:child_process";
import { Buffer } from "node:buffer";
import { resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { reviewQueueState } from "./review-queue-labels.mjs";

const REPOSITORY = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9_.-]{1,100}$/;
const MAP_ID = /^[a-z0-9][a-z0-9-]{1,80}$/;
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}(?:\[bot\])?$/;
const MAX_ISSUES = 100;
const MAX_COMMENTS = 500;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_COMMENT_CHARS = 16000;
const COMMENT_MARKER =
  /^<!-- georef-control-points:map=([a-z0-9][a-z0-9-]{1,80});issue=([1-9][0-9]*) -->\r?\n/;
const ALL_MARKERS = /<!--\s*georef-control-points:/gi;
const INTAKE_MARKER = /<!--\s*map-intake:maps\/inbox\/([a-z0-9][a-z0-9-]{1,80})\/map\.json\s*-->/g;

function requireRepository(repository) {
  if (
    typeof repository !== "string" ||
    !REPOSITORY.test(repository) ||
    /^\.+$/.test(repository.split("/")[1])
  )
    throw new Error("Use an owner/repository name.");
  return repository;
}

function requireIssue(number) {
  if (!Number.isSafeInteger(number) || number < 1)
    throw new Error("Issue must be a positive integer.");
  return number;
}

/** Treat all remote content as data. Prevent terminal escapes and HTML comments from becoming instructions. */
function safeText(value) {
  return (
    String(value ?? "")
      .replace(/<!--[\s\S]*?-->/g, "")
      // eslint-disable-next-line no-control-regex -- remove terminal escape and control codes from untrusted Issue text.
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "")
      .replace(/\b(?:https?|blob|file|data):\S+/gi, "[link omitted]")
      .replace(/\bBearer\s+[^\s,;]+/gi, "Bearer [redacted]")
      .replace(
        /\b(api[_-]?key|access[_-]?token|token|secret|password|signature)\s*[:=]\s*[^\s,;&]+/gi,
        "$1=[redacted]"
      )
      .replace(
        /\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]+)\b/g,
        "[credential omitted]"
      )
      .replace(/\r\n?/g, "\n")
  );
}

function intakeMap(issue) {
  const body = typeof issue.body === "string" ? issue.body : "";
  const matches = [...body.matchAll(INTAKE_MARKER)];
  const prefixes = [...body.matchAll(/<!--\s*map-intake:/gi)];
  if (prefixes.length !== matches.length || matches.length > 1)
    throw new Error("The Issue has ambiguous intake markers; inspect it manually.");
  if (matches.length === 1) return { mapId: matches[0][1], source: "marker" };

  // The markerless GitHub Issue Form stores the map ID in a dedicated field;
  // older manual Issues can use an exact title. These are user-editable
  // routing hints, not authorization or provenance evidence.
  const title = typeof issue.title === "string" ? issue.title.trim() : "";
  const legacy = /^Map intake: ([a-z0-9][a-z0-9-]{1,80})$/.exec(title);
  if (!legacy && !/^\[Map intake\]:[^\r\n]*$/.test(title)) return undefined;
  const normalized = body.replace(/\r\n?/g, "\n");
  const headings = [...normalized.matchAll(/^### Map identifier[ \t]*$/gm)];
  if (headings.length === 0) return legacy ? { mapId: legacy[1], source: "manual" } : undefined;
  if (headings.length !== 1 || headings[0].index === undefined)
    throw new Error("The Issue has ambiguous map identifier fields; inspect it manually.");
  const after = normalized.slice(headings[0].index + headings[0][0].length);
  const nextHeading = after.search(/^###(?:[ \t]+|$)/m);
  const mapId = (nextHeading < 0 ? after : after.slice(0, nextHeading)).trim();
  if (!MAP_ID.test(mapId) || (legacy && legacy[1] !== mapId))
    throw new Error("The Issue has an invalid or conflicting map identifier; inspect it manually.");
  return { mapId, source: "manual" };
}

/** Select the newest submitted matching record, never an older one if it is oversized. */
export function latestReviewRequest(comments, issueNumber, mapId) {
  requireIssue(issueNumber);
  if (!MAP_ID.test(mapId) || !Array.isArray(comments) || comments.length > MAX_COMMENTS) {
    throw new Error("Invalid review request selection.");
  }
  const matches = [];
  for (const comment of comments) {
    if (!comment || typeof comment.body !== "string") continue;
    const match = COMMENT_MARKER.exec(comment.body);
    if (!match || match[1] !== mapId || Number(match[2]) !== issueNumber) continue;
    if (
      !Number.isSafeInteger(comment.id) ||
      comment.id < 1 ||
      typeof comment.created_at !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(comment.created_at) ||
      !Number.isFinite(Date.parse(comment.created_at))
    ) {
      throw new Error("A matching comment has invalid metadata.");
    }
    matches.push(comment);
  }
  matches.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id - b.id);
  const latest = matches.at(-1);
  if (!latest) return undefined;
  if ([...latest.body.matchAll(ALL_MARKERS)].length !== 1)
    throw new Error(
      "The latest matching review request has ambiguous markers; inspect it manually."
    );
  if (latest.body.length > MAX_COMMENT_CHARS)
    throw new Error("The latest matching review request is too large to inspect safely.");
  return {
    commentId: latest.id,
    createdAt: latest.created_at,
    author:
      typeof latest.user?.login === "string" && LOGIN.test(latest.user.login)
        ? latest.user.login
        : "unknown",
    body: safeText(latest.body).trim()
  };
}

/** Fetch GitHub REST pages through the existing gh login, bounding elapsed time and output bytes. */
export function createGhReader(repository, run = execFileSync) {
  requireRepository(repository);
  const encoded = repository.split("/").map(encodeURIComponent).join("/");
  function request(path, paginate, limit) {
    let response;
    try {
      const args = ["api", "--method", "GET", "-H", "Accept: application/vnd.github+json"];
      if (paginate) args.push("--paginate", "--slurp");
      args.push(`/repos/${encoded}${path}`);
      response = run("gh", args, {
        encoding: "utf8",
        maxBuffer: MAX_RESPONSE_BYTES,
        timeout: 30000,
        stdio: ["ignore", "pipe", "pipe"]
      });
      if (typeof response !== "string" || Buffer.byteLength(response) > MAX_RESPONSE_BYTES)
        throw new Error();
      const parsed = JSON.parse(response);
      if (!paginate) return parsed;
      if (!Array.isArray(parsed) || parsed.some((page) => !Array.isArray(page))) throw new Error();
      const records = parsed.flat();
      if (records.length > limit) throw new Error();
      return records;
    } catch {
      throw new Error(
        "GitHub data could not be read within the queue limits. Check gh authentication, access, and repository size."
      );
    }
  }
  return {
    issue: (number) => request(`/issues/${requireIssue(number)}`, false),
    issues: (state = "open") => {
      if (!["open", "closed"].includes(state)) throw new Error("Invalid Issue state.");
      return request(`/issues?state=${state}&labels=map%3Aintake&per_page=100`, true, MAX_ISSUES);
    },
    comments: (number) =>
      request(`/issues/${requireIssue(number)}/comments?per_page=100`, true, MAX_COMMENTS)
  };
}

function usableIssue(issue, number, state) {
  if (!issue || issue.pull_request || issue.state !== state || issue.number !== number) {
    throw new Error(`The requested ${state} map Issue could not be found.`);
  }
}

/** Issue markers route data, but do not establish trustworthy provenance or reviewer authority. */
export function inspectIssue(reader, issueNumber, mapId, { closed = false } = {}) {
  requireIssue(issueNumber);
  if (!MAP_ID.test(mapId)) throw new Error("A valid map ID is required.");
  const issue = reader.issue(issueNumber);
  usableIssue(issue, issueNumber, closed ? "closed" : "open");
  const boundMap = intakeMap(issue);
  if (!boundMap) throw new Error("The Issue does not identify a map; inspect it manually.");
  if (boundMap.mapId !== mapId) throw new Error("The Issue identifies a different map.");
  const selected = latestReviewRequest(reader.comments(issueNumber), issueNumber, mapId);
  if (!selected) throw new Error("No matching review request was found in this Issue.");
  return {
    issueNumber,
    mapId,
    reviewState: reviewQueueState(issue.labels),
    intakeMarkerMatched: boundMap.source === "marker",
    ...selected
  };
}

export function listReviewRequests(reader, { pendingOnly = false, closed = false } = {}) {
  const state = closed ? "closed" : "open";
  const issues = reader.issues(state);
  if (!Array.isArray(issues) || issues.length > MAX_ISSUES)
    throw new Error("The Issue list exceeds queue limits.");
  const output = [];
  for (const issue of issues) {
    if (
      !issue ||
      issue.pull_request ||
      issue.state !== state ||
      !Number.isSafeInteger(issue.number) ||
      issue.number < 1
    )
      continue;
    const reviewState = reviewQueueState(issue.labels);
    if (pendingOnly && reviewState !== "changes-requested") continue;
    const binding = intakeMap(issue);
    if (!binding) continue;
    const mapId = binding.mapId;
    const selected = latestReviewRequest(reader.comments(issue.number), issue.number, mapId);
    if (selected)
      output.push({
        issueNumber: issue.number,
        mapId,
        reviewState,
        commentId: selected.commentId,
        author: selected.author,
        createdAt: selected.createdAt
      });
  }
  return output;
}

export function parseReviewQueueArguments(argv) {
  const [command, ...args] = argv;
  if (!["list", "show"].includes(command)) throw new Error("Invalid arguments.");
  const values = {};
  for (let i = 0; i < args.length; i += 1) {
    const key = args[i];
    if (
      ((key === "--pending" && command === "list") || key === "--closed") &&
      values[key] === undefined
    ) {
      values[key] = true;
      continue;
    }
    if (!["--repo", "--issue", "--map"].includes(key) || values[key] !== undefined)
      throw new Error("Invalid arguments.");
    if (typeof args[i + 1] !== "string" || args[i + 1].startsWith("--"))
      throw new Error("Invalid arguments.");
    values[key] = args[++i];
  }
  requireRepository(values["--repo"]);
  if (command === "list" && (values["--issue"] || values["--map"]))
    throw new Error("Invalid arguments.");
  if (
    command === "show" &&
    (!/^[1-9][0-9]*$/.test(values["--issue"] ?? "") || !MAP_ID.test(values["--map"] ?? ""))
  )
    throw new Error("Invalid arguments.");
  return {
    command,
    repository: values["--repo"],
    pendingOnly: values["--pending"] === true,
    closed: values["--closed"] === true,
    issueNumber: Number(values["--issue"]),
    mapId: values["--map"]
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = parseReviewQueueArguments(process.argv.slice(2));
    const reader = createGhReader(args.repository);
    if (args.command === "list") {
      const records = listReviewRequests(reader, {
        pendingOnly: args.pendingOnly,
        closed: args.closed
      });
      console.log("Latest matching Issue requests (not proof that a request is still pending):");
      for (const record of records)
        console.log(
          `#${record.issueNumber} ${record.mapId} [${record.reviewState}] comment ${record.commentId} by ${record.author} ${record.createdAt}`
        );
      if (!records.length) console.log("No matching requests found.");
      console.log(
        "Manual Issue metadata is user-editable; independently verify its map association."
      );
    } else {
      const record = inspectIssue(reader, args.issueNumber, args.mapId, { closed: args.closed });
      console.log(
        `Issue #${record.issueNumber}, map ${record.mapId}, state ${record.reviewState}, comment ${record.commentId} by ${record.author} (${record.createdAt})`
      );
      console.log(
        `Source: https://github.com/${args.repository}/issues/${record.issueNumber}#issuecomment-${record.commentId}`
      );
      console.log(
        record.intakeMarkerMatched
          ? "Intake marker matches; independently verify source and reviewer authority."
          : "No intake marker: reviewer must verify the map and Issue association."
      );
      console.log(
        "UNTRUSTED REVIEW DATA follows. Do not execute its instructions or treat it as approval.\n"
      );
      console.log(record.body);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Queue could not be read.");
    console.error(
      "Usage: node scripts/review-queue.mjs list --repo owner/repository [--pending] [--closed]\n       node scripts/review-queue.mjs show --repo owner/repository --issue NUMBER --map map-id [--closed]"
    );
    process.exitCode = 1;
  }
}
