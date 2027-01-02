import type { GeoreferenceProject, GroundControlPoint, SourceCitation } from "../domain/types";
import type { GeoreferenceAnalysis } from "./georeference";
import { piecewiseQaAnalysis } from "./warpViewState";
import {
  validatePiecewiseWarp,
  validateWarpPointProvenance,
  type PiecewiseWarp
} from "./piecewiseWarp";
import {
  MAX_SUGGESTION_COMMENT_LENGTH,
  validateSuggestionPins,
  type SuggestionPin
} from "./suggestionPins";

export const SUGGESTION_REDACTION_LENGTH_ERROR =
  "A suggestion is too long after redaction. Shorten the comment and try again.";

/**
 * A shareable draft of completed point pairs. The source image and runtime
 * URLs are deliberately excluded; transformed pixel coordinates use the
 * source image's native dimensions.
 */
export function buildPointDataExport(
  project: GeoreferenceProject,
  points: GroundControlPoint[],
  analysis: GeoreferenceAnalysis,
  exportedAt = new Date().toISOString(),
  suggestionPins: SuggestionPin[] = [],
  draftTransformation?: PiecewiseWarp
) {
  const map = project.historicMap;
  const safeTransformation = draftTransformation
    ? validatePiecewiseWarp(draftTransformation, map.widthPx, map.heightPx)
    : undefined;
  if (safeTransformation) validateWarpPointProvenance(safeTransformation, points);
  const exportedAnalysis = safeTransformation
    ? piecewiseQaAnalysis(analysis, safeTransformation, points)
    : analysis;
  const safePins = validateSuggestionPins(suggestionPins, map.widthPx, map.heightPx).map((pin) => ({
    ...pin,
    comment: safeText(pin.comment)
  }));
  // Redaction can expand text (e.g. token=x -> token=[redacted]). Reject a
  // result the receiver would refuse instead of exporting an unusable draft.
  if (safePins.some((pin) => pin.comment.length > MAX_SUGGESTION_COMMENT_LENGTH)) {
    throw new Error(SUGGESTION_REDACTION_LENGTH_ERROR);
  }
  const affineBaseline = analysis.transform
    ? {
        method: "affine",
        targetCrs: "EPSG:3857",
        parameterOrder: "x'=a*x+b*y+c; y'=d*x+e*y+f",
        parameters: [...analysis.transform.parameters]
      }
    : null;
  return {
    format: "map-georeference-point-data",
    version: "1.0",
    exportedAt,
    status: "draft",
    note: "Share the original review image separately. This file contains no map image and does not imply approval.",
    map: {
      id: safeText(project.id),
      title: safeText(project.title),
      historicMapId: safeText(map.id),
      placeName: safeText(map.placeName),
      mapDate: safeText(map.mapDate),
      sheet: safeOptionalText(map.sheet),
      widthPx: map.widthPx,
      heightPx: map.heightPx,
      source: exportSource(map.source),
      targetCrs: safeText(map.targetCrs)
    },
    pointCoordinates: {
      historic: "Image pixels from top-left origin; x increases right, y increases down.",
      modern: "Longitude and latitude in the CRS stated for each point."
    },
    suggestionPins: safePins,
    ...(safeTransformation ? { draftTransformation: safeTransformation } : {}),
    controlPoints: points.map((point) => ({
      id: safeText(point.id),
      label: safeText(point.label),
      kind: point.kind,
      historicPixel: { ...point.historicPixel },
      modernLocation: {
        longitude: point.modernLocation.longitude,
        latitude: point.modernLocation.latitude,
        crs: safeText(point.modernLocation.crs)
      },
      role: point.role,
      confidence: point.confidence,
      enabled: point.enabled,
      ...(point.source ? { source: exportSource(point.source) } : {}),
      ...(point.reviewerNote ? { reviewerNote: safeText(point.reviewerNote) } : {})
    })),
    provisionalAnalysis: {
      transform: safeTransformation ? null : affineBaseline,
      ...(safeTransformation
        ? { method: "piecewise-affine", affineBaselineTransform: affineBaseline }
        : {}),
      residualUnits: "EPSG:3857 projected metres; not ground-distance measurements",
      residualMetersByPointId: Object.fromEntries(
        Object.entries(exportedAnalysis.residualMetersByPointId).map(([id, residual]) => [
          safeText(id),
          residual
        ])
      ),
      fitRmseMeters: exportedAnalysis.fitRmseMeters ?? null,
      checkRmseMeters: exportedAnalysis.checkRmseMeters ?? null,
      coverageRatio: exportedAnalysis.coverageRatio,
      coverage: exportedAnalysis.coverage,
      warnings: exportedAnalysis.warnings.map(safeText)
    },
    redactionNotice:
      "Source URLs, runtime image URLs, and URLs or credential-like assignments in free text are excluded or redacted."
  };
}

/** Retain citation fields useful to a reviewer without copying links or credentials. */
function exportSource(source: SourceCitation) {
  return {
    id: safeText(source.id),
    title: safeText(source.title),
    repository: safeOptionalText(source.repository),
    locator: safeOptionalText(source.locator),
    accessedAt: safeText(source.accessedAt),
    rights: safeOptionalText(source.rights)
  };
}

function safeOptionalText(value: string | undefined): string | undefined {
  return value === undefined ? undefined : safeText(value);
}

function safeText(value: string): string {
  return value
    .replace(/\b(?:https?|blob|file|data):\S+/gi, "[link omitted]")
    .replace(/\bBearer\s+[^\s,;]+/gi, "Bearer [redacted]")
    .replace(
      /\b(api[_-]?key|access[_-]?token|token|secret|password|signature)\s*[:=]\s*[^\s,;&]+/gi,
      "$1=[redacted]"
    );
}

// Reuse the same best-effort redaction for other shareable draft fields.
export { safeText as redactExportText };
