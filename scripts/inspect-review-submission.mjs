import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { validateReviewSubmission } from "./dropbox-review-submit.mjs";

const MAX_SUBMISSION_BYTES = 1024 * 1024;
const MAX_IMAGE_BYTES = 50 * 1024 * 1024;
const MAX_POINTS = 2000;
const MAX_MERCATOR_LATITUDE = 85.0511287798;
const SHA256 = /^[a-f0-9]{64}$/i;

/** Only report counts from untrusted modern-reference context, never treat it as evidence. */
function inspectReferenceContext(context, pointIds) {
  if (context === undefined) return undefined;
  const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  const validCoordinate = (value) =>
    record(value) &&
    Number.isFinite(value.longitude) &&
    Math.abs(value.longitude) <= 180 &&
    Number.isFinite(value.latitude) &&
    Math.abs(value.latitude) <= MAX_MERCATOR_LATITUDE;
  const validName = (value) => typeof value === "string" && value.length > 0 && value.length <= 80;
  const validDistance = (value) => Number.isFinite(value) && value >= 0 && value <= 100;
  if (
    !record(context) ||
    context.version !== "1.0" ||
    context.crs !== "EPSG:4326" ||
    context.radiusMeters !== 100 ||
    !Array.isArray(context.points) ||
    context.points.length !== pointIds.size
  )
    throw new Error("Invalid modern-reference candidate context.");
  const seen = new Set();
  let available = 0;
  let unavailable = 0;
  for (const point of context.points) {
    if (
      !record(point) ||
      typeof point.pointId !== "string" ||
      !pointIds.has(point.pointId) ||
      seen.has(point.pointId)
    )
      throw new Error("Invalid or duplicate modern-reference point identifier.");
    seen.add(point.pointId);
    if (point.status === "unavailable") {
      if (!["not-captured", "size-limit"].includes(point.reason))
        throw new Error("Invalid modern-reference availability reason.");
      unavailable += 1;
      continue;
    }
    if (
      point.status !== "available" ||
      typeof point.capturedAt !== "string" ||
      !Number.isFinite(Date.parse(point.capturedAt)) ||
      !Number.isFinite(point.zoom) ||
      point.zoom < 14 ||
      point.zoom > 24 ||
      typeof point.truncated !== "boolean" ||
      !Array.isArray(point.roads) ||
      point.roads.length > 3 ||
      !Array.isArray(point.intersections) ||
      point.intersections.length > 3 ||
      point.roads.some(
        (road) =>
          !record(road) ||
          !validName(road.name) ||
          !validDistance(road.distanceMeters) ||
          !validCoordinate(road.nearest)
      ) ||
      point.intersections.some(
        (intersection) =>
          !record(intersection) ||
          !Array.isArray(intersection.roads) ||
          intersection.roads.length !== 2 ||
          !intersection.roads.every(validName) ||
          !validDistance(intersection.distanceMeters) ||
          !validCoordinate(intersection.location) ||
          intersection.gradeUnverified !== true
      )
    )
      throw new Error("Invalid modern-reference candidates.");
    available += 1;
  }
  const source = "OpenFreeMap / OpenMapTiles / OpenStreetMap contributors";
  if (
    available
      ? context.source !== source ||
        context.sourceUrl !== "https://openfreemap.org/" ||
        context.coverage !== "loaded-viewport-only" ||
        context.attribution !== "© OpenStreetMap contributors; OpenMapTiles; OpenFreeMap" ||
        context.attributionUrl !== "https://www.openstreetmap.org/copyright" ||
        context.license !== "OpenStreetMap data: ODbL-1.0" ||
        context.licenseUrl !== "https://opendatacommons.org/licenses/odbl/1-0/"
      : context.source !== null ||
        context.sourceUrl !== null ||
        context.coverage !== null ||
        context.attribution !== null ||
        context.attributionUrl !== null ||
        context.license !== null ||
        context.licenseUrl !== null
  )
    throw new Error("Invalid modern-reference source metadata.");
  return {
    availablePoints: available,
    unavailablePoints: unavailable,
    source: available ? source : null,
    status: "partial-unverified-loaded-tiles"
  };
}

/** Inspect a downloaded draft; no result here validates its historical evidence. */
export function inspectReviewSubmission(bytes, imageSha256) {
  const metadata = validateReviewSubmission(bytes);
  const draft = JSON.parse(bytes.toString("utf8"));
  const { map, controlPoints } = draft.pointData;
  if (
    !Number.isSafeInteger(map.widthPx) ||
    map.widthPx < 1 ||
    !Number.isSafeInteger(map.heightPx) ||
    map.heightPx < 1 ||
    controlPoints.length > MAX_POINTS
  )
    throw new Error("Invalid map dimensions or too many point pairs.");
  const ids = new Set();
  const counts = { enabledFit: 0, enabledCheck: 0, disabledFit: 0, disabledCheck: 0 };
  for (const point of controlPoints) {
    if (
      !point ||
      typeof point !== "object" ||
      Array.isArray(point) ||
      typeof point.id !== "string" ||
      !point.id.trim() ||
      point.id.length > 256 ||
      ids.has(point.id) ||
      !["fit", "check"].includes(point.role) ||
      typeof point.enabled !== "boolean" ||
      !point.historicPixel ||
      !Number.isFinite(point.historicPixel.x) ||
      !Number.isFinite(point.historicPixel.y) ||
      point.historicPixel.x < 0 ||
      point.historicPixel.x > map.widthPx ||
      point.historicPixel.y < 0 ||
      point.historicPixel.y > map.heightPx ||
      !point.modernLocation ||
      point.modernLocation.crs !== "EPSG:4326" ||
      !Number.isFinite(point.modernLocation.longitude) ||
      Math.abs(point.modernLocation.longitude) > 180 ||
      !Number.isFinite(point.modernLocation.latitude) ||
      Math.abs(point.modernLocation.latitude) > MAX_MERCATOR_LATITUDE
    ) {
      throw new Error("Invalid or duplicate point pair; roles and coordinates require review.");
    }
    ids.add(point.id);
    const category = `${point.enabled ? "enabled" : "disabled"}${point.role === "fit" ? "Fit" : "Check"}`;
    counts[category] += 1;
  }
  if (imageSha256 !== undefined && (typeof imageSha256 !== "string" || !SHA256.test(imageSha256))) {
    throw new Error("Invalid image checksum.");
  }
  const expected = draft.image.sha256?.toLowerCase() ?? null;
  const actual = imageSha256?.toLowerCase() ?? null;
  if (expected && actual && expected !== actual)
    throw new Error("The supplied image checksum does not match the draft.");
  return {
    format: "map-georeference-manual-review-inspection",
    version: "1.0",
    ...metadata,
    submissionSha256: createHash("sha256").update(bytes).digest("hex"),
    image: {
      kind: draft.image.kind,
      recordedSha256: expected,
      suppliedSha256: actual,
      status: !actual
        ? "image-not-supplied"
        : expected
          ? "checksum-matched"
          : "no-recorded-checksum"
    },
    pointCounts: counts,
    ...(draft.referenceContext === undefined
      ? {}
      : { referenceContext: inspectReferenceContext(draft.referenceContext, ids) }),
    suggestionCount: (draft.suggestionPins ?? draft.pointData.suggestionPins ?? []).length,
    analysis: "Submitted metrics have not been independently recomputed.",
    status: "draft-for-human-review"
  };
}

async function readBounded(path, maximum) {
  const chunks = [];
  let total = 0;
  for await (const chunk of createReadStream(path)) {
    total += chunk.length;
    if (total > maximum) throw new Error("File exceeds the permitted size.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function hashImage(path) {
  const hash = createHash("sha256");
  let total = 0;
  for await (const chunk of createReadStream(path)) {
    total += chunk.length;
    if (total > MAX_IMAGE_BYTES) throw new Error("Image exceeds the 50 MiB inspection limit.");
    hash.update(chunk);
  }
  if (total === 0) throw new Error("The supplied image is empty.");
  return hash.digest("hex");
}

async function main(args) {
  let file;
  let image;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--file" && !file && args[i + 1]) file = args[++i];
    else if (args[i] === "--image" && !image && args[i + 1]) image = args[++i];
    else
      throw new Error(
        'Usage: node scripts/inspect-review-submission.mjs --file "draft.json" [--image "map.png"]'
      );
  }
  if (!file)
    throw new Error(
      'Usage: node scripts/inspect-review-submission.mjs --file "draft.json" [--image "map.png"]'
    );
  const bytes = await readBounded(file, MAX_SUBMISSION_BYTES);
  const result = inspectReviewSubmission(bytes, image ? await hashImage(image) : undefined);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`Review inspection failed: ${error.message}\n`);
    process.exitCode = 1;
  });
}
