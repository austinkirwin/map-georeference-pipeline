import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { inspectReviewSubmission } from "./inspect-review-submission.mjs";

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_BODY_BYTES = 60 * 1024;
const MAX_LATITUDE = 85.0511287798;
const DIGEST = /^[a-f0-9]{64}$/;

function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function note(value) {
  if (value == null) return undefined;
  if (typeof value !== "string" || value.length > 2000) throw new Error("Invalid revision note.");
  // A conservative guard, not a complete secret or sensitive-data detector.
  if (
    /\b(?:gh[pousr]_[a-z0-9_]+|github_pat_[a-z0-9_]+|sk-[a-z0-9_-]+|bearer\s+\S+|(?:api[_-]?key|access[_-]?token|token|password|secret)\s*[:=]\s*\S+)/i.test(
      value
    )
  ) {
    throw new Error(
      "Revision note may contain a credential. Remove it before preparing the draft."
    );
  }
  return value.trim() || undefined;
}

/** Generate a reviewable Markdown draft from the exact submission and revision files. */
export function prepareReviewIssue(submissionBytes, revisionBytes) {
  const info = inspectReviewSubmission(submissionBytes);
  if (!info.issueNumber) throw new Error("The original submission must identify its Issue.");
  if (
    !Buffer.isBuffer(revisionBytes) ||
    !revisionBytes.length ||
    revisionBytes.length > MAX_FILE_BYTES
  )
    throw new Error("The revision must be nonempty and at most 1 MiB.");
  const source = JSON.parse(submissionBytes.toString("utf8"));
  let revision;
  try {
    revision = JSON.parse(revisionBytes.toString("utf8"));
  } catch {
    throw new Error("The revision is not valid JSON.");
  }
  const imageHash = source.image.sha256?.toLowerCase();
  if (
    source.pointData.version !== "1.0" ||
    !DIGEST.test(imageHash ?? "") ||
    !object(revision) ||
    revision.format !== "map-georeference-ai-revision" ||
    revision.version !== "1.0" ||
    revision.status !== "draft" ||
    revision.mapId !== info.mapId ||
    revision.imageSha256 !== imageHash ||
    revision.sourceSubmissionId !== info.submissionSha256 ||
    revision.round !== info.round ||
    !Array.isArray(revision.points) ||
    revision.points.length > source.pointData.controlPoints.length
  )
    throw new Error("The revision does not match the original submission and image checksum.");

  const originals = new Map(source.pointData.controlPoints.map((p) => [p.id, p]));
  const seen = new Set();
  const changes = revision.points.map((point) => {
    const original = object(point) ? originals.get(point.id) : undefined;
    if (
      !original ||
      seen.has(point.id) ||
      point.role !== original.role ||
      !object(point.historicPixel) ||
      !Number.isFinite(point.historicPixel.x) ||
      !Number.isFinite(point.historicPixel.y) ||
      point.historicPixel.x < 0 ||
      point.historicPixel.y < 0 ||
      point.historicPixel.x > source.pointData.map.widthPx ||
      point.historicPixel.y > source.pointData.map.heightPx ||
      !object(point.modernLocation) ||
      point.modernLocation.crs !== "EPSG:4326" ||
      !Number.isFinite(point.modernLocation.longitude) ||
      Math.abs(point.modernLocation.longitude) > 180 ||
      !Number.isFinite(point.modernLocation.latitude) ||
      Math.abs(point.modernLocation.latitude) > MAX_LATITUDE
    )
      throw new Error("The revision contains an invalid or mismatched point.");
    seen.add(point.id);
    const aiNote = note(point.aiNote);
    note(point.id);
    return {
      id: point.id,
      role: point.role,
      enabled: original.enabled,
      before: {
        historicPixel: { x: original.historicPixel.x, y: original.historicPixel.y },
        modernLocation: {
          longitude: original.modernLocation.longitude,
          latitude: original.modernLocation.latitude,
          crs: "EPSG:4326"
        }
      },
      proposed: {
        historicPixel: { x: point.historicPixel.x, y: point.historicPixel.y },
        modernLocation: {
          longitude: point.modernLocation.longitude,
          latitude: point.modernLocation.latitude,
          crs: "EPSG:4326"
        }
      },
      ...(aiNote ? { aiNote } : {})
    };
  });
  const overview = note(revision.aiNote);
  const details = JSON.stringify(
    { ...(overview ? { aiNote: overview } : {}), points: changes },
    null,
    2
  )
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e");
  // Use a fence longer than any backtick run in untrusted notes or point IDs.
  let fenceLength = 3;
  for (const match of details.matchAll(/`+/g))
    fenceLength = Math.max(fenceLength, match[0].length + 1);
  const fence = "`".repeat(fenceLength);
  const revisionHash = createHash("sha256").update(revisionBytes).digest("hex");
  const body = [
    `# AI-assisted georeference revision: ${info.mapId}`,
    "",
    "### Map identifier",
    "",
    info.mapId,
    "",
    "### Review context",
    "",
    `Source Issue: #${info.issueNumber} · Source review round: ${info.round}`,
    "",
    "**Unapproved draft for human review.** Confirm the map source, each proposed match, independent check points, residuals and uncertainty. This is not a zoning determination.",
    "",
    `Revision entries: ${changes.length}; source points omitted and unchanged: ${originals.size - seen.size}. Fit and check roles and enabled states are preserved.`,
    "",
    "The following is proposed point data, not an independently recomputed fit. A reviewer must inspect the overlay and calculate QA in the picker.",
    "",
    `${fence}json`,
    details,
    fence,
    "",
    `Original submission SHA-256: \`${info.submissionSha256}\``,
    `Recorded image SHA-256: \`${imageHash}\``,
    `Revision file SHA-256: \`${revisionHash}\``,
    "",
    "To inspect the actual draft, obtain the exact original submission and revision JSON files through an authorized channel. Open the same map and the follow-up or original Issue in the picker, preview both files, and explicitly apply the revision as a draft. Confirm the follow-up's relationship to the original Issue independently. An Issue description alone cannot import the revision. Share the map separately when authorized. Source suggestion pins are not restored in a fresh session; consult the original submission for them.",
    "",
    "Before creating this Issue, inspect all content for credentials, private data, accuracy and the audience's permission to see the coordinates and comments."
  ].join("\n");
  if (Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES)
    throw new Error(
      "Prepared Issue is too large. Share the revision files through an authorized channel instead."
    );
  return {
    title: `[Map intake]: AI georeference review: ${info.mapId} (round ${info.round})`,
    body
  };
}

async function readBounded(path) {
  const chunks = [];
  let total = 0;
  for await (const chunk of createReadStream(path)) {
    total += chunk.length;
    if (total > MAX_FILE_BYTES) throw new Error("File exceeds the 1 MiB limit.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function main(args) {
  if (args.length !== 4 || args[0] !== "--submission" || args[2] !== "--revision")
    throw new Error(
      'Usage: node scripts/prepare-review-issue.mjs --submission "submission.json" --revision "revision.json"'
    );
  const draft = prepareReviewIssue(await readBounded(args[1]), await readBounded(args[3]));
  process.stdout.write(`${draft.body}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`Could not prepare Issue draft: ${error.message}\n`);
    process.exitCode = 1;
  });
}
