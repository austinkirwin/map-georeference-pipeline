import type { GeoreferenceProject, GroundControlPoint } from "../domain/types";
import { analyzeGeoreference } from "./georeference";
import { validateReviewRevision } from "./reviewRevision";

const SHA256 = /^[a-f0-9]{64}$/;
const MAX_POINTS = 2000;

export interface ManualRevisionContext {
  projectId: string;
  imageUrl: string;
  widthPx: number;
  heightPx: number;
  issueNumber: number | undefined;
  pointSnapshot: string;
}

/** A preview is valid only for the same displayed image and point state. */
export function revisionContextMatches(
  a: ManualRevisionContext,
  b: ManualRevisionContext
): boolean {
  return (
    a.projectId === b.projectId &&
    a.imageUrl === b.imageUrl &&
    a.widthPx === b.widthPx &&
    a.heightPx === b.heightPx &&
    a.issueNumber === b.issueNumber &&
    a.pointSnapshot === b.pointSnapshot
  );
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Compare the provenance-sensitive fields with the reviewer's current points.
 * Other source fields are never imported from the untrusted file.
 */
function matchesSourcePoints(source: unknown, current: GroundControlPoint[]): boolean {
  if (!Array.isArray(source) || source.length !== current.length || source.length > MAX_POINTS)
    return false;
  const byId = new Map(current.map((point) => [point.id, point]));
  if (byId.size !== current.length) return false;
  const seen = new Set<string>();
  return source.every((value: unknown) => {
    if (!record(value) || typeof value.id !== "string" || seen.has(value.id)) return false;
    seen.add(value.id);
    const point = byId.get(value.id);
    if (!point || !record(value.historicPixel) || !record(value.modernLocation)) return false;
    return (
      value.role === point.role &&
      value.enabled === point.enabled &&
      value.historicPixel.x === point.historicPixel.x &&
      value.historicPixel.y === point.historicPixel.y &&
      value.modernLocation.longitude === point.modernLocation.longitude &&
      value.modernLocation.latitude === point.modernLocation.latitude &&
      value.modernLocation.crs === point.modernLocation.crs
    );
  });
}

export interface ManualRevisionInput {
  source: unknown;
  sourceFileSha256: string;
  imageSha256: string;
  revision: unknown;
  project: GeoreferenceProject;
  issueNumber: number | undefined;
  currentPoints: GroundControlPoint[];
}

/**
 * Validate an untrusted revision against the exact submitted JSON and pinned
 * image bytes. The returned candidate is a draft; no data is applied here.
 * A revision's sourceSubmissionId is the SHA-256 of the exact source JSON
 * bytes for this manual-file workflow (not a server-side submission ID).
 */
export function previewManualRevision(input: ManualRevisionInput) {
  const { source, sourceFileSha256, imageSha256, revision, project, issueNumber, currentPoints } =
    input;
  if (!SHA256.test(sourceFileSha256) || !SHA256.test(imageSha256))
    throw new Error("Source JSON and review image checksums are required.");
  if (!Number.isSafeInteger(issueNumber) || !issueNumber || issueNumber < 1)
    throw new Error("Open the map with its Issue number before importing a revision.");
  if (
    !record(source) ||
    source.format !== "map-georeference-review-submission" ||
    source.version !== "1.0" ||
    source.status !== "draft" ||
    source.mapId !== project.id ||
    source.issueNumber !== issueNumber ||
    !Number.isSafeInteger(source.round) ||
    (source.round as number) < 1 ||
    (source.round as number) > 9999 ||
    !record(source.image) ||
    (source.image.kind !== "repository-review-copy" && source.image.kind !== "local-review-copy") ||
    typeof source.image.sha256 !== "string" ||
    source.image.sha256.toLowerCase() !== imageSha256 ||
    !record(source.pointData) ||
    source.pointData.format !== "map-georeference-point-data" ||
    source.pointData.version !== "1.0" ||
    source.pointData.status !== "draft" ||
    !record(source.pointData.map) ||
    source.pointData.map.id !== project.id ||
    source.pointData.map.widthPx !== project.historicMap.widthPx ||
    source.pointData.map.heightPx !== project.historicMap.heightPx ||
    !matchesSourcePoints(source.pointData.controlPoints, currentPoints)
  )
    throw new Error(
      "The submitted draft, review image, Issue, or current points do not match. No changes were applied."
    );

  const validated = validateReviewRevision(revision, {
    mapId: project.id,
    imageSha256,
    sourceSubmissionId: sourceFileSha256,
    round: source.round as number,
    widthPx: project.historicMap.widthPx,
    heightPx: project.historicMap.heightPx,
    sourcePoints: currentPoints.map(({ id, role }) => ({ id, role }))
  });
  const replacements = new Map(validated.points.map((point) => [point.id, point]));
  const candidatePoints = currentPoints.map((point) => {
    const changed = replacements.get(point.id);
    return changed
      ? {
          ...point,
          historicPixel: { ...changed.historicPixel },
          modernLocation: { ...changed.modernLocation }
        }
      : {
          ...point,
          historicPixel: { ...point.historicPixel },
          modernLocation: { ...point.modernLocation }
        };
  });
  const changedCount = candidatePoints.filter((point, index) => {
    const prior = currentPoints[index];
    return (
      point.historicPixel.x !== prior.historicPixel.x ||
      point.historicPixel.y !== prior.historicPixel.y ||
      point.modernLocation.longitude !== prior.modernLocation.longitude ||
      point.modernLocation.latitude !== prior.modernLocation.latitude
    );
  }).length;
  return {
    candidatePoints,
    changedCount,
    omittedPointIds: validated.omittedPointIds,
    notes: validated.points
      .filter((point) => point.aiNote)
      .map((point) => ({ id: point.id, text: point.aiNote! })),
    note: validated.aiNote,
    analysis: analyzeGeoreference(
      candidatePoints,
      project.historicMap.widthPx,
      project.historicMap.heightPx
    )
  };
}
