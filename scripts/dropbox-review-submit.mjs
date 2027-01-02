import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import {
  validatePiecewiseWarp,
  validateWarpPointProvenance
} from "../src/lib/piecewiseWarpValidation.mjs";

export const MAX_SUBMISSION_BYTES = 1024 * 1024;
const MAP_ID = /^[a-z0-9][a-z0-9-]{1,80}$/;
const PATH_SEGMENT = /^[A-Za-z0-9_-]+$/;

function record(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

// Pin positions are source-image pixels, not geographic coordinates. Comments
// remain untrusted text wherever a draft is displayed or sent for analysis.
function validSuggestionPins(pins, map) {
  if (pins === undefined) return true;
  if (!Array.isArray(pins) || pins.length > 100) return false;
  if (pins.length === 0) return true;
  if (!positiveInteger(map.widthPx) || !positiveInteger(map.heightPx)) return false;
  const ids = new Set();
  for (const pin of pins) {
    if (
      !record(pin) ||
      typeof pin.id !== "string" ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(pin.id) ||
      ids.has(pin.id) ||
      !record(pin.historicPixel) ||
      !Number.isFinite(pin.historicPixel.x) ||
      !Number.isFinite(pin.historicPixel.y) ||
      pin.historicPixel.x < 0 ||
      pin.historicPixel.y < 0 ||
      pin.historicPixel.x > map.widthPx ||
      pin.historicPixel.y > map.heightPx ||
      typeof pin.comment !== "string" ||
      !pin.comment.trim() ||
      pin.comment.length > 2000 ||
      (pin.scope !== undefined && pin.scope !== "area" && pin.scope !== "map") ||
      (pin.requestLocalWarp !== undefined && typeof pin.requestLocalWarp !== "boolean") ||
      (pin.requestLocalWarp === true && pin.scope === "map") ||
      (pin.linkedPinIds !== undefined &&
        (!Array.isArray(pin.linkedPinIds) ||
          pin.linkedPinIds.length >= 100 ||
          pin.linkedPinIds.some(
            (id) => typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id)
          ) ||
          new Set(pin.linkedPinIds).size !== pin.linkedPinIds.length))
    )
      return false;
    ids.add(pin.id);
  }
  const byId = new Map(pins.map((pin) => [pin.id, pin]));
  for (const pin of pins) {
    for (const id of pin.linkedPinIds ?? []) {
      if (id === pin.id || !byId.get(id)?.linkedPinIds?.includes(pin.id)) return false;
    }
  }
  return true;
}

function matchingPinCopies(first, second) {
  if (first === undefined || second === undefined) return true;
  return (
    first.length === second.length &&
    first.every((pin, index) => {
      const other = second[index];
      return (
        pin.id === other.id &&
        pin.historicPixel.x === other.historicPixel.x &&
        pin.historicPixel.y === other.historicPixel.y &&
        pin.comment === other.comment &&
        (pin.scope ?? "area") === (other.scope ?? "area") &&
        (pin.requestLocalWarp ?? false) === (other.requestLocalWarp ?? false) &&
        JSON.stringify([...(pin.linkedPinIds ?? [])].sort()) ===
          JSON.stringify([...(other.linkedPinIds ?? [])].sort())
      );
    })
  );
}

/** Validate the submission without trusting any map metadata as a path or command. */
export function validateReviewSubmission(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > MAX_SUBMISSION_BYTES) {
    throw new Error("The review JSON must be nonempty and at most 1 MiB.");
  }
  let draft;
  try {
    draft = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new Error("The review submission is not valid JSON.");
  }
  if (
    !record(draft) ||
    draft.format !== "map-georeference-review-submission" ||
    draft.version !== "1.0" ||
    draft.status !== "draft" ||
    typeof draft.mapId !== "string" ||
    !MAP_ID.test(draft.mapId) ||
    !positiveInteger(draft.round) ||
    draft.round > 9999 ||
    !(draft.issueNumber === null || positiveInteger(draft.issueNumber)) ||
    typeof draft.createdAt !== "string" ||
    !Number.isFinite(Date.parse(draft.createdAt)) ||
    (draft.requestAiControlPoints !== undefined &&
      typeof draft.requestAiControlPoints !== "boolean") ||
    (draft.origin !== undefined && draft.origin !== "codex-initial-context") ||
    !record(draft.pointData) ||
    draft.pointData.format !== "map-georeference-point-data" ||
    draft.pointData.status !== "draft" ||
    !record(draft.pointData.map) ||
    draft.pointData.map.id !== draft.mapId ||
    !Array.isArray(draft.pointData.controlPoints) ||
    !validSuggestionPins(draft.suggestionPins, draft.pointData.map) ||
    !validSuggestionPins(draft.pointData.suggestionPins, draft.pointData.map) ||
    !matchingPinCopies(draft.suggestionPins, draft.pointData.suggestionPins) ||
    !record(draft.image) ||
    !["repository-review-copy", "local-review-copy"].includes(draft.image.kind) ||
    !(draft.image.sha256 === null || /^[a-f0-9]{64}$/i.test(draft.image.sha256))
  ) {
    throw new Error("The review submission has invalid or inconsistent draft metadata.");
  }
  if (
    draft.draftTransformation !== undefined ||
    draft.pointData.draftTransformation !== undefined
  ) {
    if (
      !draft.draftTransformation ||
      !draft.pointData.draftTransformation ||
      !/^[a-f0-9]{64}$/i.test(draft.image.sha256 ?? "")
    )
      throw new Error("A draft transformation requires matching copies and an image checksum.");
    const { widthPx, heightPx } = draft.pointData.map;
    const outer = validatePiecewiseWarp(draft.draftTransformation, widthPx, heightPx);
    const inner = validatePiecewiseWarp(draft.pointData.draftTransformation, widthPx, heightPx);
    if (JSON.stringify(outer) !== JSON.stringify(inner))
      throw new Error("The draft transformation copies do not match.");
    validateWarpPointProvenance(outer, draft.pointData.controlPoints);
  }
  if (
    draft.origin === "codex-initial-context" &&
    (draft.requestAiControlPoints !== true ||
      draft.pointData.controlPoints.length !== 0 ||
      !positiveInteger(draft.issueNumber) ||
      !/^[a-f0-9]{64}$/.test(draft.image.sha256 ?? "") ||
      (draft.suggestionPins?.length ?? 0) !== 0 ||
      (draft.pointData.suggestionPins?.length ?? 0) !== 0)
  )
    throw new Error(
      "The initial AI context must have an image checksum and no human points or pins."
    );
  return {
    mapId: draft.mapId,
    round: draft.round,
    issueNumber: draft.issueNumber,
    requestAiControlPoints: draft.requestAiControlPoints === true
  };
}

function normalizeFolder(path, name) {
  if (typeof path !== "string" || !path.startsWith("/")) {
    throw new Error(`${name} must be an absolute Dropbox folder path.`);
  }
  const parts = path.slice(1).split("/");
  if (parts.some((part) => !PATH_SEGMENT.test(part))) {
    throw new Error(`${name} contains an invalid folder segment.`);
  }
  return `/${parts.join("/")}`;
}

/** Keep review output under a dedicated root and outside the watched intake tree. */
export function reviewDropboxPath({ submission, bytes, reviewRoot, intakeRoot }) {
  const root = normalizeFolder(reviewRoot, "DROPBOX_REVIEW_ROOT");
  const intake = normalizeFolder(intakeRoot, "DROPBOX_INGEST_ROOT");
  const normalizedRoot = root.toLowerCase();
  const normalizedIntake = intake.toLowerCase();
  if (
    !(
      normalizedRoot === "/review-submissions" || normalizedRoot.startsWith("/review-submissions/")
    ) ||
    normalizedRoot === normalizedIntake ||
    normalizedRoot.startsWith(`${normalizedIntake}/`) ||
    normalizedIntake.startsWith(`${normalizedRoot}/`)
  ) {
    throw new Error(
      "The review folder must be under /review-submissions and separate from intake."
    );
  }
  const hash = createHash("sha256").update(bytes).digest("hex");
  return `${root}/${submission.mapId}/round-${submission.round}-${hash}.json`;
}

async function request(fetchImplementation, url, options, description) {
  let response;
  try {
    response = await fetchImplementation(url, options);
  } catch {
    throw new Error(`Dropbox ${description} failed to connect.`);
  }
  if (!response.ok) throw new Error(`Dropbox ${description} failed with HTTP ${response.status}.`);
  return response;
}

/** Explicit local upload only; no Issue write, closure, or map upload. */
export async function submitReviewToDropbox({
  bytes,
  reviewRoot = "/review-submissions",
  intakeRoot = "/intake",
  appKey,
  appSecret,
  refreshToken,
  fetchImplementation = fetch,
  dryRun = false
}) {
  const submission = validateReviewSubmission(bytes);
  const path = reviewDropboxPath({ submission, bytes, reviewRoot, intakeRoot });
  if (dryRun) return { path, dryRun: true };
  if (![appKey, appSecret, refreshToken].every((item) => typeof item === "string" && item.length)) {
    throw new Error("DROPBOX_APP_KEY, DROPBOX_APP_SECRET, and DROPBOX_REFRESH_TOKEN are required.");
  }
  const tokenResponse = await request(
    fetchImplementation,
    "https://api.dropboxapi.com/oauth2/token",
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${appKey}:${appSecret}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken })
    },
    "OAuth token exchange"
  );
  let token;
  try {
    token = await tokenResponse.json();
  } catch {
    throw new Error("Dropbox OAuth token exchange returned invalid JSON.");
  }
  if (!record(token) || typeof token.access_token !== "string" || !token.access_token) {
    throw new Error("Dropbox OAuth token exchange did not return an access token.");
  }
  await request(
    fetchImplementation,
    "https://content.dropboxapi.com/2/files/upload",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token.access_token}`,
        "Content-Type": "application/octet-stream",
        "Dropbox-API-Arg": JSON.stringify({
          path,
          mode: { ".tag": "add" },
          autorename: false,
          mute: true,
          strict_conflict: true
        })
      },
      body: bytes
    },
    "review upload"
  );
  return { path, dryRun: false };
}

async function main() {
  const args = process.argv.slice(2);
  const fileIndex = args.indexOf("--file");
  const dryRun = args.includes("--dry-run");
  if (
    fileIndex < 0 ||
    !args[fileIndex + 1] ||
    args[fileIndex + 1].startsWith("--") ||
    args.length !== (dryRun ? 3 : 2)
  ) {
    throw new Error(
      "Usage: node scripts/dropbox-review-submit.mjs --file <review.json> [--dry-run]"
    );
  }
  const file = args[fileIndex + 1];
  const metadata = await stat(file);
  if (!metadata.isFile() || metadata.size > MAX_SUBMISSION_BYTES) {
    throw new Error("The review JSON must be a file at most 1 MiB.");
  }
  const bytes = await readFile(file);
  const result = await submitReviewToDropbox({
    bytes,
    reviewRoot: process.env.DROPBOX_REVIEW_ROOT || "/review-submissions",
    intakeRoot: process.env.DROPBOX_INGEST_ROOT || "/intake",
    appKey: process.env.DROPBOX_APP_KEY,
    appSecret: process.env.DROPBOX_APP_SECRET,
    refreshToken: process.env.DROPBOX_REFRESH_TOKEN,
    dryRun
  });
  process.stdout.write(`${result.dryRun ? "Validated" : "Uploaded"} draft to ${result.path}.\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(
      `Review submission failed: ${error instanceof Error ? error.message : "unknown error"}\n`
    );
    process.exitCode = 1;
  });
}
