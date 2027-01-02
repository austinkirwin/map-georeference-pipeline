import type { ControlPointRole, HistoricPixel, MapCoordinate } from "../domain/types";
import {
  validatePiecewiseWarp,
  validateWarpPointProvenance,
  type PiecewiseWarp
} from "./piecewiseWarp";

const DIGEST = /^[a-f0-9]{64}$/;
const MAP_ID = /^[a-z0-9][a-z0-9-]{1,80}$/;
const MAX_POINTS = 2000;
const MAX_NOTE_LENGTH = 2000;
const MAX_FINDINGS = 100;
const FINDING_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
// The current affine analysis uses EPSG:3857 and cannot evaluate the poles.
const MAX_MERCATOR_LATITUDE = 85.0511287798;

export interface RevisionContext {
  mapId: string;
  imageSha256: string;
  sourceSubmissionId: string;
  round: number;
  widthPx: number;
  heightPx: number;
  sourcePoints: ReadonlyArray<{
    id: string;
    role: ControlPointRole;
    enabled?: boolean;
    historicPixel?: HistoricPixel;
    modernLocation?: MapCoordinate;
  }>;
  allowProposedPointSet?: boolean;
}

export interface RevisionPoint {
  id: string;
  role: ControlPointRole;
  historicPixel: HistoricPixel;
  modernLocation: MapCoordinate;
  aiNote?: string;
}

export interface ProposedRevisionPoint extends RevisionPoint {
  label: string;
}

/** A model suggestion for human review, not a verified spatial finding. */
export interface RevisionFinding {
  id: string;
  text: string;
  target:
    | { kind: "point"; pointId: string }
    | { kind: "pixel"; historicPixel: HistoricPixel }
    | { kind: "map" };
}

/** A validated shape, not evidence that the model's interpretation is correct. */
export interface ReviewRevision {
  format: "map-georeference-ai-revision";
  version: "1.0";
  status: "draft";
  mapId: string;
  imageSha256: string;
  sourceSubmissionId: string;
  round: number;
  points: RevisionPoint[];
  omittedPointIds: string[];
  proposedPointSet?: { mode: "replace"; points: ProposedRevisionPoint[] };
  draftTransformation?: PiecewiseWarp;
  aiNote?: string;
  findings?: RevisionFinding[];
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function note(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.length > MAX_NOTE_LENGTH) {
    throw new Error("Invalid AI revision note.");
  }
  return value.trim() || undefined;
}

/**
 * Validate untrusted model output against trusted submission provenance.
 * Output contains only whitelisted data and remains a draft. Missing points
 * are listed explicitly; no points, roles, QA metrics, or approval are inferred.
 * Text remains untrusted and must be rendered as text, never executed as code.
 */
export function validateReviewRevision(value: unknown, context: RevisionContext): ReviewRevision {
  if (
    !MAP_ID.test(context.mapId) ||
    !DIGEST.test(context.imageSha256) ||
    !DIGEST.test(context.sourceSubmissionId) ||
    !Number.isSafeInteger(context.round) ||
    context.round < 1 ||
    context.round > 9999 ||
    !Number.isSafeInteger(context.widthPx) ||
    context.widthPx < 1 ||
    !Number.isSafeInteger(context.heightPx) ||
    context.heightPx < 1 ||
    !Array.isArray(context.sourcePoints) ||
    context.sourcePoints.length > MAX_POINTS
  ) {
    throw new Error("Invalid trusted revision context.");
  }
  const source = new Map<string, ControlPointRole>();
  for (const point of context.sourcePoints) {
    if (
      !point ||
      typeof point.id !== "string" ||
      !point.id.trim() ||
      point.id.length > 256 ||
      source.has(point.id) ||
      (point.role !== "fit" && point.role !== "check")
    ) {
      throw new Error("Invalid trusted revision context.");
    }
    source.set(point.id, point.role);
  }
  if (
    !record(value) ||
    value.format !== "map-georeference-ai-revision" ||
    value.version !== "1.0" ||
    value.status !== "draft" ||
    value.mapId !== context.mapId ||
    value.imageSha256 !== context.imageSha256 ||
    value.sourceSubmissionId !== context.sourceSubmissionId ||
    value.round !== context.round ||
    !Array.isArray(value.points) ||
    value.points.length > source.size
  ) {
    throw new Error("Invalid or mismatched AI revision.");
  }
  const seen = new Set<string>();
  const points: RevisionPoint[] = value.points.map((candidate: unknown) => {
    if (
      !record(candidate) ||
      typeof candidate.id !== "string" ||
      seen.has(candidate.id) ||
      !source.has(candidate.id) ||
      source.get(candidate.id) !== candidate.role ||
      !record(candidate.historicPixel) ||
      typeof candidate.historicPixel.x !== "number" ||
      !Number.isFinite(candidate.historicPixel.x) ||
      candidate.historicPixel.x < 0 ||
      candidate.historicPixel.x > context.widthPx ||
      typeof candidate.historicPixel.y !== "number" ||
      !Number.isFinite(candidate.historicPixel.y) ||
      candidate.historicPixel.y < 0 ||
      candidate.historicPixel.y > context.heightPx ||
      !record(candidate.modernLocation) ||
      candidate.modernLocation.crs !== "EPSG:4326" ||
      typeof candidate.modernLocation.longitude !== "number" ||
      !Number.isFinite(candidate.modernLocation.longitude) ||
      Math.abs(candidate.modernLocation.longitude) > 180 ||
      typeof candidate.modernLocation.latitude !== "number" ||
      !Number.isFinite(candidate.modernLocation.latitude) ||
      Math.abs(candidate.modernLocation.latitude) > MAX_MERCATOR_LATITUDE
    ) {
      throw new Error("Invalid AI revision point.");
    }
    seen.add(candidate.id);
    const aiNote = note(candidate.aiNote);
    return {
      id: candidate.id,
      role: source.get(candidate.id)!,
      historicPixel: { x: candidate.historicPixel.x, y: candidate.historicPixel.y },
      modernLocation: {
        longitude: candidate.modernLocation.longitude,
        latitude: candidate.modernLocation.latitude,
        crs: "EPSG:4326"
      },
      ...(aiNote ? { aiNote } : {})
    };
  });
  let proposedPointSet: ReviewRevision["proposedPointSet"];
  if (value.proposedPointSet !== undefined) {
    const set = value.proposedPointSet;
    if (
      context.allowProposedPointSet !== true ||
      points.length !== 0 ||
      (value.omittedPointIds !== undefined &&
        (!Array.isArray(value.omittedPointIds) || value.omittedPointIds.length !== 0)) ||
      !record(set) ||
      Object.keys(set).sort().join(",") !== "mode,points" ||
      set.mode !== "replace" ||
      !Array.isArray(set.points) ||
      set.points.length === 0 ||
      set.points.length > MAX_POINTS
    )
      throw new Error("Invalid or unrequested proposed point set.");
    const ids = new Set<string>();
    const proposedPoints: ProposedRevisionPoint[] = set.points.map((point: unknown) => {
      if (
        !record(point) ||
        Object.keys(point).some(
          (key) =>
            !["id", "label", "role", "historicPixel", "modernLocation", "aiNote"].includes(key)
        ) ||
        typeof point.id !== "string" ||
        !FINDING_ID.test(point.id) ||
        ids.has(point.id) ||
        source.has(point.id) ||
        typeof point.label !== "string" ||
        !point.label.trim() ||
        point.label.length > 500 ||
        // eslint-disable-next-line no-control-regex -- reject controls in untrusted labels.
        /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(point.label) ||
        (point.role !== "fit" && point.role !== "check") ||
        !record(point.historicPixel) ||
        Object.keys(point.historicPixel).sort().join(",") !== "x,y" ||
        typeof point.historicPixel.x !== "number" ||
        !Number.isFinite(point.historicPixel.x) ||
        point.historicPixel.x < 0 ||
        point.historicPixel.x > context.widthPx ||
        typeof point.historicPixel.y !== "number" ||
        !Number.isFinite(point.historicPixel.y) ||
        point.historicPixel.y < 0 ||
        point.historicPixel.y > context.heightPx ||
        !record(point.modernLocation) ||
        Object.keys(point.modernLocation).sort().join(",") !== "crs,latitude,longitude" ||
        point.modernLocation.crs !== "EPSG:4326" ||
        typeof point.modernLocation.longitude !== "number" ||
        !Number.isFinite(point.modernLocation.longitude) ||
        Math.abs(point.modernLocation.longitude) > 180 ||
        typeof point.modernLocation.latitude !== "number" ||
        !Number.isFinite(point.modernLocation.latitude) ||
        Math.abs(point.modernLocation.latitude) > MAX_MERCATOR_LATITUDE
      )
        throw new Error("Invalid proposed AI landmark pair.");
      ids.add(point.id);
      const aiNote = note(point.aiNote);
      return {
        id: point.id,
        label: point.label.trim(),
        role: point.role,
        historicPixel: { x: point.historicPixel.x, y: point.historicPixel.y },
        modernLocation: {
          longitude: point.modernLocation.longitude,
          latitude: point.modernLocation.latitude,
          crs: "EPSG:4326"
        },
        ...(aiNote ? { aiNote } : {})
      };
    });
    proposedPointSet = { mode: "replace", points: proposedPoints };
  }
  let draftTransformation: PiecewiseWarp | undefined;
  if (value.draftTransformation !== undefined) {
    draftTransformation = validatePiecewiseWarp(
      value.draftTransformation,
      context.widthPx,
      context.heightPx
    );
    const changes = new Map(points.map((point) => [point.id, point]));
    const boundPoints = proposedPointSet
      ? proposedPointSet.points.map((point) => ({ ...point, enabled: true }))
      : context.sourcePoints.map((point) => {
          const changed = changes.get(point.id);
          const historicPixel = changed?.historicPixel ?? point.historicPixel;
          const modernLocation = changed?.modernLocation ?? point.modernLocation;
          if (typeof point.enabled !== "boolean" || !historicPixel || !modernLocation)
            throw new Error("A draft transformation requires verified source points.");
          return {
            id: point.id,
            role: point.role,
            enabled: point.enabled,
            historicPixel,
            modernLocation
          };
        });
    validateWarpPointProvenance(draftTransformation, boundPoints);
  }
  const aiNote = note(value.aiNote);
  let findings: RevisionFinding[] | undefined;
  if (value.findings !== undefined) {
    if (!Array.isArray(value.findings) || value.findings.length > MAX_FINDINGS)
      throw new Error("Invalid AI review findings.");
    const findingIds = new Set<string>();
    findings = value.findings.map((item: unknown): RevisionFinding => {
      if (
        !record(item) ||
        typeof item.id !== "string" ||
        !FINDING_ID.test(item.id) ||
        findingIds.has(item.id) ||
        typeof item.text !== "string" ||
        !item.text.trim() ||
        item.text.length > MAX_NOTE_LENGTH ||
        // eslint-disable-next-line no-control-regex -- reject unsafe controls and text direction overrides in untrusted findings.
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(
          item.text
        ) ||
        !record(item.target)
      )
        throw new Error("Invalid AI review finding.");
      findingIds.add(item.id);
      const { target } = item;
      const keys = Object.keys(target);
      if (
        target.kind === "point" &&
        keys.length === 2 &&
        typeof target.pointId === "string" &&
        (proposedPointSet
          ? proposedPointSet.points.some((point) => point.id === target.pointId)
          : source.has(target.pointId))
      )
        return {
          id: item.id,
          text: item.text.trim(),
          target: { kind: "point", pointId: target.pointId }
        };
      if (target.kind === "pixel" && keys.length === 2 && record(target.historicPixel)) {
        const pixel = target.historicPixel;
        if (
          Object.keys(pixel).length === 2 &&
          typeof pixel.x === "number" &&
          Number.isFinite(pixel.x) &&
          pixel.x >= 0 &&
          pixel.x <= context.widthPx &&
          typeof pixel.y === "number" &&
          Number.isFinite(pixel.y) &&
          pixel.y >= 0 &&
          pixel.y <= context.heightPx
        )
          return {
            id: item.id,
            text: item.text.trim(),
            target: { kind: "pixel", historicPixel: { x: pixel.x, y: pixel.y } }
          };
      }
      if (target.kind === "map" && keys.length === 1)
        return { id: item.id, text: item.text.trim(), target: { kind: "map" } };
      throw new Error("Invalid AI review finding target.");
    });
  }
  return {
    format: "map-georeference-ai-revision",
    version: "1.0",
    status: "draft",
    mapId: context.mapId,
    imageSha256: context.imageSha256,
    sourceSubmissionId: context.sourceSubmissionId,
    round: context.round,
    points,
    omittedPointIds: proposedPointSet ? [] : [...source.keys()].filter((id) => !seen.has(id)),
    ...(proposedPointSet ? { proposedPointSet } : {}),
    ...(draftTransformation ? { draftTransformation } : {}),
    ...(aiNote ? { aiNote } : {}),
    ...(findings ? { findings } : {})
  };
}
