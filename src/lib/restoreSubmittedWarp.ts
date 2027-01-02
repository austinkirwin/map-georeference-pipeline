import type { GeoreferenceProject, GroundControlPoint } from "../domain/types";
import { previewManualRevision } from "./manualRevisionImport";

export function hasSubmittedWarp(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("The saved review data is invalid.");
  const source = value as Record<string, unknown>;
  const pointData = source.pointData;
  const nested =
    pointData && typeof pointData === "object" && !Array.isArray(pointData)
      ? (pointData as Record<string, unknown>).draftTransformation
      : undefined;
  return source.draftTransformation !== undefined || nested !== undefined;
}

/** Restore only the exact submitted warp and points after image and source verification. */
export function restoreSubmittedWarp(input: {
  source: unknown;
  sourceSha256: string;
  imageSha256: string;
  project: GeoreferenceProject;
  issueNumber: number;
  currentPoints: GroundControlPoint[];
}) {
  if (!hasSubmittedWarp(input.source)) return undefined;
  const source = input.source as Record<string, unknown>;

  const revision = {
    format: "map-georeference-ai-revision",
    version: "1.0",
    status: "draft",
    mapId: input.project.id,
    imageSha256: input.imageSha256,
    sourceSubmissionId: input.sourceSha256,
    round: source.round,
    points: []
  };
  const result = previewManualRevision({
    source,
    sourceFileSha256: input.sourceSha256,
    imageSha256: input.imageSha256,
    revision,
    project: input.project,
    issueNumber: input.issueNumber,
    currentPoints: input.currentPoints,
    freshSession: input.currentPoints.length === 0
  });
  if (!result.draftTransformation || !result.draftTransformationImageSha256)
    throw new Error("The saved local warp could not be verified.");
  return {
    warp: result.draftTransformation,
    imageSha256: result.draftTransformationImageSha256,
    points: result.candidatePoints
  };
}
