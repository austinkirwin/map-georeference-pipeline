import type { GeoreferenceProject, GroundControlPoint } from "../domain/types";
import { analyzeGeoreference } from "./georeference";
import { validateReviewRevision } from "./reviewRevision";
import { separateReviewerFindings } from "./reviewerFindings";
import { validatePiecewiseWarp, validateWarpPointProvenance } from "./piecewiseWarp";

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

/** Reconstruct only validated, whitelisted fields from an untrusted submission. */
function readSourcePoints(
  value: unknown,
  width: number,
  height: number,
  allowEmpty = false
): GroundControlPoint[] {
  if (!Array.isArray(value) || (!allowEmpty && !value.length) || value.length > MAX_POINTS)
    throw new Error("The original submission has no usable point pairs.");
  const seen = new Set<string>();
  const text = (v: unknown, max: number): v is string =>
    // eslint-disable-next-line no-control-regex -- reject unsafe control characters in untrusted submission text.
    typeof v === "string" && v.length <= max && !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(v);
  return value.map((v: unknown) => {
    if (
      !record(v) ||
      !text(v.id, 256) ||
      !v.id.trim() ||
      seen.has(v.id) ||
      !text(v.label, 500) ||
      ![
        "road_intersection",
        "bridge",
        "rail_crossing",
        "civic_building",
        "shoreline",
        "other"
      ].includes(String(v.kind)) ||
      (v.role !== "fit" && v.role !== "check") ||
      (v.confidence !== "low" && v.confidence !== "medium" && v.confidence !== "high") ||
      typeof v.enabled !== "boolean" ||
      !record(v.historicPixel) ||
      !record(v.modernLocation) ||
      typeof v.historicPixel.x !== "number" ||
      !Number.isFinite(v.historicPixel.x) ||
      v.historicPixel.x < 0 ||
      v.historicPixel.x > width ||
      typeof v.historicPixel.y !== "number" ||
      !Number.isFinite(v.historicPixel.y) ||
      v.historicPixel.y < 0 ||
      v.historicPixel.y > height ||
      v.modernLocation.crs !== "EPSG:4326" ||
      typeof v.modernLocation.longitude !== "number" ||
      !Number.isFinite(v.modernLocation.longitude) ||
      Math.abs(v.modernLocation.longitude) > 180 ||
      typeof v.modernLocation.latitude !== "number" ||
      !Number.isFinite(v.modernLocation.latitude) ||
      Math.abs(v.modernLocation.latitude) > 85.0511287798 ||
      (v.reviewerNote !== undefined && !text(v.reviewerNote, 2000))
    )
      throw new Error("The original submission contains an invalid point.");
    seen.add(v.id);
    let source: GroundControlPoint["source"];
    if (v.source !== undefined) {
      const s = v.source;
      if (
        !record(s) ||
        !text(s.id, 256) ||
        !text(s.title, 500) ||
        !text(s.accessedAt, 100) ||
        (s.repository !== undefined && !text(s.repository, 500)) ||
        (s.locator !== undefined && !text(s.locator, 500)) ||
        (s.rights !== undefined && !text(s.rights, 500))
      )
        throw new Error("The original submission contains an invalid point source.");
      source = {
        id: s.id,
        title: s.title,
        accessedAt: s.accessedAt,
        ...(typeof s.repository === "string" ? { repository: s.repository } : {}),
        ...(typeof s.locator === "string" ? { locator: s.locator } : {}),
        ...(typeof s.rights === "string" ? { rights: s.rights } : {})
      };
    }
    return {
      id: v.id,
      label: v.label,
      kind: v.kind as GroundControlPoint["kind"],
      role: v.role,
      confidence: v.confidence,
      enabled: v.enabled,
      historicPixel: { x: v.historicPixel.x, y: v.historicPixel.y },
      modernLocation: {
        longitude: v.modernLocation.longitude,
        latitude: v.modernLocation.latitude,
        crs: "EPSG:4326"
      },
      ...(source ? { source } : {}),
      ...(typeof v.reviewerNote === "string" ? { reviewerNote: v.reviewerNote } : {})
    };
  });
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
  freshSession?: boolean;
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
    (source.requestAiControlPoints !== undefined &&
      typeof source.requestAiControlPoints !== "boolean") ||
    (!input.freshSession && source.issueNumber !== issueNumber) ||
    !Number.isSafeInteger(source.issueNumber) ||
    (source.issueNumber as number) < 1 ||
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
    (input.freshSession
      ? currentPoints.length !== 0
      : !matchesSourcePoints(source.pointData.controlPoints, currentPoints))
  )
    throw new Error(
      "The submitted draft, review image, Issue, or current points do not match. No changes were applied."
    );

  const initialContext = source.origin === "codex-initial-context";
  if (
    initialContext &&
    (source.requestAiControlPoints !== true ||
      !Array.isArray(source.pointData.controlPoints) ||
      source.pointData.controlPoints.length !== 0)
  )
    throw new Error(
      "The initial AI context must contain no submitted points and request an AI point set."
    );

  const baselinePoints = input.freshSession
    ? readSourcePoints(
        source.pointData.controlPoints,
        project.historicMap.widthPx,
        project.historicMap.heightPx,
        initialContext
      )
    : currentPoints;
  let sourceTransformation;
  if (
    source.draftTransformation !== undefined ||
    source.pointData.draftTransformation !== undefined
  ) {
    if (!source.draftTransformation || !source.pointData.draftTransformation)
      throw new Error("The submitted transformation copies do not match.");
    const top = validatePiecewiseWarp(
      source.draftTransformation,
      project.historicMap.widthPx,
      project.historicMap.heightPx
    );
    const nested = validatePiecewiseWarp(
      source.pointData.draftTransformation,
      project.historicMap.widthPx,
      project.historicMap.heightPx
    );
    if (JSON.stringify(top) !== JSON.stringify(nested))
      throw new Error("The submitted transformation copies do not match.");
    validateWarpPointProvenance(top, baselinePoints);
    sourceTransformation = top;
  }
  const validated = validateReviewRevision(revision, {
    mapId: project.id,
    imageSha256,
    sourceSubmissionId: sourceFileSha256,
    round: source.round as number,
    widthPx: project.historicMap.widthPx,
    heightPx: project.historicMap.heightPx,
    allowProposedPointSet: source.requestAiControlPoints === true,
    sourcePoints: baselinePoints.map(({ id, role, enabled, historicPixel, modernLocation }) => ({
      id,
      role,
      enabled,
      historicPixel,
      modernLocation
    }))
  });
  if (initialContext && !validated.proposedPointSet)
    throw new Error("The initial AI draft must include proposed point pairs.");
  const separated = separateReviewerFindings(
    source,
    validated.findings ?? [],
    project.historicMap.widthPx,
    project.historicMap.heightPx
  );
  const replacements = new Map(validated.points.map((point) => [point.id, point]));
  const candidatePoints: GroundControlPoint[] = validated.proposedPointSet
    ? validated.proposedPointSet.points.map((point) => ({
        id: point.id,
        label: point.label,
        kind: "other",
        role: point.role,
        confidence: "low",
        enabled: true,
        historicPixel: { ...point.historicPixel },
        modernLocation: { ...point.modernLocation }
      }))
    : baselinePoints.map((point) => {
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
  const candidateTransformation = validated.draftTransformation ?? sourceTransformation;
  if (candidateTransformation)
    validateWarpPointProvenance(candidateTransformation, candidatePoints);
  const changedCount = validated.proposedPointSet
    ? validated.proposedPointSet.points.length
    : candidatePoints.filter((point, index) => {
        const prior = baselinePoints[index];
        return (
          point.historicPixel.x !== prior.historicPixel.x ||
          point.historicPixel.y !== prior.historicPixel.y ||
          point.modernLocation.longitude !== prior.modernLocation.longitude ||
          point.modernLocation.latitude !== prior.modernLocation.latitude
        );
      }).length;
  return {
    candidatePoints,
    draftTransformation: candidateTransformation,
    draftTransformationImageSha256: candidateTransformation ? imageSha256 : undefined,
    baselinePoints,
    sourceOrigin: initialContext ? "codex-initial-context" : "reviewer-submission",
    sourceIssueNumber: source.issueNumber as number,
    changedCount,
    pointSetReplacesSource: Boolean(validated.proposedPointSet),
    proposedPointCount: validated.proposedPointSet?.points.length ?? 0,
    omittedPointIds: validated.omittedPointIds,
    notes: (validated.proposedPointSet?.points ?? validated.points)
      .filter((point) => point.aiNote)
      .map((point) => ({ id: point.id, text: point.aiNote! })),
    note: validated.aiNote,
    findings: separated.aiFindings,
    reviewerFindings: separated.reviewerFindings,
    reviewerWarning: separated.warning,
    analysis: analyzeGeoreference(
      candidatePoints,
      project.historicMap.widthPx,
      project.historicMap.heightPx
    )
  };
}
