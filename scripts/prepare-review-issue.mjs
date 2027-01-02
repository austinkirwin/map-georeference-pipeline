import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import process from "node:process";
import { TextDecoder } from "node:util";
import { pathToFileURL } from "node:url";
import { inspectReviewSubmission } from "./inspect-review-submission.mjs";
import {
  validatePiecewiseWarp,
  validateWarpPointProvenance
} from "../src/lib/piecewiseWarpValidation.mjs";

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_BODY_BYTES = 60 * 1024;
const MAX_LATITUDE = 85.0511287798;
const DIGEST = /^[a-f0-9]{64}$/;
const FINDING_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const MAX_FINDINGS = 100;
const BUNDLE_START = "<!-- georef-ai-revision-bundle:start -->";
const BUNDLE_END = "<!-- georef-ai-revision-bundle:end -->";
const REVISION_START = "<!-- georef-ai-revision-json-base64:start -->";
const REVISION_END = "<!-- georef-ai-revision-json-base64:end -->";
const CREDENTIAL =
  /\b(?:gh[pousr]_[a-z0-9_]+|github_pat_[a-z0-9_]+|sk-[a-z0-9_-]+|bearer\s+\S+|(?:api[_-]?key|access[_-]?token|token|password|secret)\s*[:=]\s*\S+)/i;

function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Exact revision bytes are published, so ignored extension fields are not safe. */
function onlyKeys(value, allowed) {
  return object(value) && Object.keys(value).every((key) => allowed.includes(key));
}

/** JSON.parse accepts duplicate keys, leaving ignored original bytes in the published bundle. */
function rejectDuplicateKeys(json) {
  const containers = [];
  for (let i = 0; i < json.length; i += 1) {
    const char = json[i];
    if (char === '"') {
      const start = i;
      i += 1;
      while (i < json.length) {
        if (json[i] === "\\") {
          i += 2;
          continue;
        }
        if (json[i] === '"') break;
        i += 1;
      }
      let next = i + 1;
      while (next < json.length && /\s/.test(json[next])) next += 1;
      if (json[next] === ":") {
        const container = containers.at(-1);
        const key = JSON.parse(json.slice(start, i + 1));
        if (!(container instanceof Set) || container.has(key))
          throw new Error("The revision contains duplicate or malformed JSON keys.");
        container.add(key);
      }
    } else if (char === "{") {
      containers.push(new Set());
    } else if (char === "[") {
      containers.push(null);
    } else if (char === "}" || char === "]") {
      containers.pop();
    }
  }
}

function note(value) {
  if (value == null) return undefined;
  if (typeof value !== "string" || value.length > 2000) throw new Error("Invalid revision note.");
  // A conservative guard, not a complete secret or sensitive-data detector.
  if (CREDENTIAL.test(value)) {
    throw new Error(
      "Revision note may contain a credential. Remove it before preparing the draft."
    );
  }
  return value.trim() || undefined;
}

/** Revision bytes are embedded exactly; reject known credentials in every field,
 * including unknown fields and decoded JSON escapes, before constructing a draft. */
function rejectCredentials(value) {
  const pending = [value];
  while (pending.length) {
    const current = pending.pop();
    if (typeof current === "string") {
      if (CREDENTIAL.test(current))
        throw new Error("Revision may contain a credential. Remove it before preparing the draft.");
    } else if (Array.isArray(current)) {
      for (const item of current) pending.push(item);
    } else if (object(current)) {
      for (const [key, item] of Object.entries(current)) {
        if (
          /^(?:api[_-]?key|access[_-]?token|token|password|secret)$/i.test(key) &&
          item != null &&
          item !== ""
        )
          throw new Error(
            "Revision may contain a credential. Remove it before preparing the draft."
          );
        pending.push(key, item);
      }
    }
  }
}

function escapeText(value) {
  return value
    .replace(/[\r\n]+/g, " ")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replace(/([\\`*_{}[\]()#!|])/g, "\\$1")
    .replaceAll("@", "&#64;");
}

/** Findings are untrusted draft data; positions are never inferred. */
function reviewFindings(value, originals, map) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_FINDINGS)
    throw new Error("Invalid AI review findings.");
  const seen = new Set();
  return value.map((item) => {
    if (
      !onlyKeys(item, ["id", "text", "target"]) ||
      typeof item.id !== "string" ||
      !FINDING_ID.test(item.id) ||
      seen.has(item.id) ||
      typeof item.text !== "string" ||
      !item.text.trim() ||
      item.text.length > 2000 ||
      // eslint-disable-next-line no-control-regex -- reject controls and bidi overrides in untrusted text.
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(
        item.text
      ) ||
      !object(item.target)
    )
      throw new Error("Invalid AI review finding.");
    const text = note(item.text);
    if (!text) throw new Error("Invalid AI review finding.");
    seen.add(item.id);
    const target = item.target;
    const keys = Object.keys(target);
    if (
      target.kind === "point" &&
      keys.length === 2 &&
      typeof target.pointId === "string" &&
      originals.has(target.pointId)
    ) {
      note(target.pointId);
      return { id: item.id, text, target: { kind: "point", pointId: target.pointId } };
    }
    if (target.kind === "pixel" && keys.length === 2 && object(target.historicPixel)) {
      const pixel = target.historicPixel;
      if (
        Object.keys(pixel).length === 2 &&
        typeof pixel.x === "number" &&
        Number.isFinite(pixel.x) &&
        pixel.x >= 0 &&
        pixel.x <= map.widthPx &&
        typeof pixel.y === "number" &&
        Number.isFinite(pixel.y) &&
        pixel.y >= 0 &&
        pixel.y <= map.heightPx
      )
        return {
          id: item.id,
          text,
          target: { kind: "pixel", historicPixel: { x: pixel.x, y: pixel.y } }
        };
    }
    if (target.kind === "map" && keys.length === 1)
      return { id: item.id, text, target: { kind: "map" } };
    throw new Error("Invalid AI review finding target.");
  });
}

/** Generate a reviewable Markdown draft from the exact submission and revision files. */
export function prepareReviewIssue(
  submissionBytes,
  revisionBytes,
  { repositoryData = false, allowUnresolvedInheritedWarp = false } = {}
) {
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
  let revisionText;
  try {
    revisionText = new TextDecoder("utf-8", { fatal: true }).decode(revisionBytes);
    revision = JSON.parse(revisionText);
  } catch {
    throw new Error("The revision is not valid UTF-8 JSON.");
  }
  rejectDuplicateKeys(revisionText);
  rejectCredentials(revision);
  const imageHash = source.image.sha256?.toLowerCase();
  if (
    source.pointData.version !== "1.0" ||
    !DIGEST.test(imageHash ?? "") ||
    !onlyKeys(revision, [
      "format",
      "version",
      "status",
      "mapId",
      "imageSha256",
      "sourceSubmissionId",
      "round",
      "points",
      "proposedPointSet",
      "draftTransformation",
      "omittedPointIds",
      "aiNote",
      "findings"
    ]) ||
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
  let proposedPointSet;
  if (revision.proposedPointSet !== undefined) {
    const proposal = revision.proposedPointSet;
    if (
      source.requestAiControlPoints !== true ||
      !onlyKeys(proposal, ["mode", "points"]) ||
      proposal.mode !== "replace" ||
      !Array.isArray(proposal.points) ||
      proposal.points.length < 1 ||
      proposal.points.length > 2000 ||
      revision.points.length !== 0
    )
      throw new Error(
        "An alternative point set requires an explicit request and cannot be combined with point edits."
      );
    const ids = new Set();
    const points = proposal.points.map((point) => {
      if (
        !onlyKeys(point, ["id", "label", "role", "historicPixel", "modernLocation", "aiNote"]) ||
        typeof point.id !== "string" ||
        !FINDING_ID.test(point.id) ||
        ids.has(point.id) ||
        originals.has(point.id) ||
        typeof point.label !== "string" ||
        !point.label.trim() ||
        point.label.length > 500 ||
        // eslint-disable-next-line no-control-regex -- reject controls and bidi overrides in untrusted point labels.
        /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(point.label) ||
        !["fit", "check"].includes(point.role) ||
        !onlyKeys(point.historicPixel, ["x", "y"]) ||
        !Number.isFinite(point.historicPixel.x) ||
        point.historicPixel.x < 0 ||
        point.historicPixel.x > source.pointData.map.widthPx ||
        !Number.isFinite(point.historicPixel.y) ||
        point.historicPixel.y < 0 ||
        point.historicPixel.y > source.pointData.map.heightPx ||
        !onlyKeys(point.modernLocation, ["longitude", "latitude", "crs"]) ||
        point.modernLocation.crs !== "EPSG:4326" ||
        !Number.isFinite(point.modernLocation.longitude) ||
        Math.abs(point.modernLocation.longitude) > 180 ||
        !Number.isFinite(point.modernLocation.latitude) ||
        Math.abs(point.modernLocation.latitude) > MAX_LATITUDE
      )
        throw new Error("Invalid AI-proposed point pair.");
      ids.add(point.id);
      const label = note(point.label);
      const aiNote = note(point.aiNote);
      return {
        id: point.id,
        label,
        role: point.role,
        historicPixel: point.historicPixel,
        modernLocation: point.modernLocation,
        ...(aiNote ? { aiNote } : {})
      };
    });
    proposedPointSet = { mode: "replace", points };
  }
  if (source.origin === "codex-initial-context" && !proposedPointSet)
    throw new Error("The initial AI draft must include proposed point pairs.");
  const seen = new Set();
  const changes = revision.points.map((point) => {
    const original = object(point) ? originals.get(point.id) : undefined;
    if (
      !original ||
      !onlyKeys(point, ["id", "role", "historicPixel", "modernLocation", "aiNote"]) ||
      seen.has(point.id) ||
      point.role !== original.role ||
      !onlyKeys(point.historicPixel, ["x", "y"]) ||
      !Number.isFinite(point.historicPixel.x) ||
      !Number.isFinite(point.historicPixel.y) ||
      point.historicPixel.x < 0 ||
      point.historicPixel.y < 0 ||
      point.historicPixel.x > source.pointData.map.widthPx ||
      point.historicPixel.y > source.pointData.map.heightPx ||
      !onlyKeys(point.modernLocation, ["longitude", "latitude", "crs"]) ||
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
  if (revision.omittedPointIds !== undefined) {
    const expectedOmitted = proposedPointSet
      ? []
      : [...originals.keys()].filter((id) => !seen.has(id));
    if (
      !Array.isArray(revision.omittedPointIds) ||
      revision.omittedPointIds.length !== expectedOmitted.length ||
      revision.omittedPointIds.some((id, index) => id !== expectedOmitted[index])
    )
      throw new Error("The revision contains invalid omitted point identifiers.");
  }
  let draftTransformation;
  if (revision.draftTransformation !== undefined || source.draftTransformation !== undefined) {
    draftTransformation = validatePiecewiseWarp(
      revision.draftTransformation ?? source.draftTransformation,
      source.pointData.map.widthPx,
      source.pointData.map.heightPx
    );
    const byId = new Map(changes.map((change) => [change.id, change.proposed]));
    const boundPoints = proposedPointSet
      ? proposedPointSet.points.map((point) => ({ ...point, enabled: true }))
      : source.pointData.controlPoints.map((point) => ({ ...point, ...byId.get(point.id) }));
    // Builder-only preflight: a changed point can make the inherited mesh
    // temporarily incompatible until a replacement has been generated.
    // Explicit replacement meshes and all publishing calls stay strict.
    if (!allowUnresolvedInheritedWarp || revision.draftTransformation !== undefined)
      validateWarpPointProvenance(draftTransformation, boundPoints);
  }
  const overview = note(revision.aiNote);
  const findingPoints = proposedPointSet
    ? new Map(proposedPointSet.points.map((point) => [point.id, point]))
    : originals;
  const findings = reviewFindings(revision.findings, findingPoints, source.pointData.map);
  const details = JSON.stringify(
    {
      ...(overview ? { aiNote: overview } : {}),
      points: changes,
      ...(proposedPointSet ? { proposedPointSet } : {}),
      ...(draftTransformation
        ? {
            draftTransformation: {
              method: draftTransformation.method,
              fitPointIds: draftTransformation.fitPointIds,
              vertices: draftTransformation.vertices.length,
              triangles: draftTransformation.triangles.length
            }
          }
        : {}),
      ...(findings.length ? { findings } : {})
    },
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
    ...(findings.length
      ? [
          "### AI findings for review",
          "",
          ...findings.map((finding) => {
            const target =
              finding.target.kind === "point"
                ? `Point ${escapeText(finding.target.pointId)}`
                : finding.target.kind === "pixel"
                  ? `Historic pixel (${finding.target.historicPixel.x}, ${finding.target.historicPixel.y})`
                  : "Whole map";
            return `- ${escapeText(finding.id)} — ${target}: ${escapeText(finding.text)}`;
          }),
          ""
        ]
      : []),
    proposedPointSet
      ? `Alternative point set: ${proposedPointSet.points.length} proposed pairs. Explicit application replaces the current working points; fit and check roles remain separate. The submitted originals remain in the source record.`
      : `Revision entries: ${changes.length}; source points omitted and unchanged: ${originals.size - seen.size}. Fit and check roles and enabled states are preserved.`,
    "",
    draftTransformation
      ? "The revision includes an unapproved piecewise transformation. Inspect the overlay, independent checks and local distortion before accepting it."
      : "The following is proposed point data, not an independently recomputed fit. A reviewer must inspect the overlay and calculate QA in the picker.",
    "",
    `${fence}json`,
    details,
    fence,
    "",
    `Original submission SHA-256: \`${info.submissionSha256}\``,
    `Recorded image SHA-256: \`${imageHash}\``,
    `Revision file SHA-256: \`${revisionHash}\``,
    "",
    "<details><summary>Machine-readable revision draft</summary>",
    "",
    BUNDLE_START,
    `source-issue:${info.issueNumber}`,
    `revision-sha256:${revisionHash}`,
    REVISION_START,
    revisionBytes.toString("base64"),
    REVISION_END,
    BUNDLE_END,
    "",
    "</details>",
    "",
    "This Issue contains the exact revision JSON, but not the original submission or historic image. Open GitHub Pages, enter this map ID and the newly created follow-up Issue number in the launcher, and select Load review from this Issue. The Issue number is assigned only after the Issue is created. Confirm the follow-up's relationship to the source Issue independently. Preview the verified submission and revision, then explicitly apply the draft. If the source Issue's original submission has changed, use the exact saved submission and revision files instead. Share the authorized map separately. Source suggestion pins are not restored in a fresh session; consult the original submission for them.",
    "",
    "Before creating this Issue, inspect all content for credentials, private data, accuracy and the audience's permission to see the coordinates and comments."
  ].join("\n");
  if (!repositoryData && Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES)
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
