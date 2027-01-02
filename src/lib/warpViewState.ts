import type { GroundControlPoint } from "../domain/types";
import type { GeoreferenceAnalysis } from "./georeference";
import { analyzePiecewiseWarp, type PiecewiseWarp } from "./piecewiseWarp";

/** A draft is bound to its exact reviewed point set and map/Issue context. */
export interface WorkingWarp {
  warp: PiecewiseWarp;
  imageSha256: string;
  context: string;
  pointSnapshot: string;
}

/** Pin editing must not hide the draft under review. */
export function isDraftPreviewVisible(state: {
  showCandidate: boolean;
  candidateIsCurrent: boolean;
  candidateImageMatches: boolean;
  movingPoint: boolean;
  pendingHistoricPoint: boolean;
  editingSuggestion: boolean;
}): boolean {
  return (
    state.showCandidate &&
    state.candidateIsCurrent &&
    state.candidateImageMatches &&
    !state.movingPoint &&
    !state.pendingHistoricPoint
  );
}

export function currentWorkingWarp(
  draft: WorkingWarp | undefined,
  context: string,
  points: GroundControlPoint[]
): WorkingWarp | undefined {
  return draft && draft.context === context && draft.pointSnapshot === JSON.stringify(points)
    ? draft
    : undefined;
}

/** Calculate errors and fit-point coverage from the visible warp. */
export function piecewiseQaAnalysis(
  baseline: GeoreferenceAnalysis,
  warp: PiecewiseWarp,
  points: GroundControlPoint[]
): GeoreferenceAnalysis {
  const measured = analyzePiecewiseWarp(warp, points);
  const fitIds = new Set(warp.fitPointIds);
  const fitPoints = points.filter(
    (point) => point.enabled && point.role === "fit" && fitIds.has(point.id)
  );
  const xs = fitPoints.map((point) => point.historicPixel.x);
  const ys = fitPoints.map((point) => point.historicPixel.y);
  const coverageRatio = fitPoints.length
    ? Math.min(
        1,
        ((Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys))) /
          (warp.widthPx * warp.heightPx)
      )
    : 0;
  const coverage = coverageRatio < 0.22 ? "poor" : coverageRatio < 0.48 ? "adequate" : "good";
  const warnings = [
    ...baseline.warnings.filter(
      (warning) =>
        !warning.includes("affine transform") && !warning.includes("Fit points are clustered")
    ),
    ...(fitPoints.length >= 3 && coverage === "poor"
      ? ["Warp fit points are clustered. Spread them across the map sheet before approval."]
      : []),
    ...measured.warnings,
    "Sheet coverage describes the warp fit-point bounding box, not verified accuracy between points."
  ];
  return {
    ...baseline,
    residualMetersByPointId: measured.residualMetersByPointId,
    fitRmseMeters: measured.fitRmseMeters,
    checkRmseMeters: measured.checkRmseMeters,
    coverageRatio,
    coverage,
    warnings: [...new Set(warnings)]
  };
}
