import type { ControlPointRole, GroundControlPoint } from "../domain/types";
import { controlPointNumbers } from "./controlPointNumbers";
import { formattedFindingText } from "./findingDisplay";
import type { RevisionFinding } from "./reviewRevision";

/** Session-only context; the validated review JSON is never modified. */
export type DisplayFinding = RevisionFinding & {
  reviewedPoint?: { id: string; role: ControlPointRole; number: number };
};

export function withReviewedPoints(
  findings: RevisionFinding[],
  reviewedPoints: GroundControlPoint[]
): DisplayFinding[] {
  const numbers = controlPointNumbers(reviewedPoints);
  const points = new Map(reviewedPoints.map((point) => [point.id, point]));
  return findings.map((finding) => {
    if (finding.target.kind !== "point") return finding;
    const point = points.get(finding.target.pointId);
    const number = point && numbers.get(point.id);
    if (!point || number === undefined) throw new Error("The reviewed point is unavailable.");
    return { ...finding, reviewedPoint: { id: point.id, role: point.role, number } };
  });
}

function pointName(role: ControlPointRole, number: number): string {
  return `${role === "fit" ? "Fit" : "Check"} Point ${number}`;
}

/** Prefer the live map number while retaining the reviewed number if it differs. */
export function findingLocationLabel(
  finding: DisplayFinding,
  points: GroundControlPoint[]
): string {
  const reviewed = finding.reviewedPoint;
  const id = reviewed?.id ?? (finding.target.kind === "point" ? finding.target.pointId : undefined);
  if (id) {
    const point = points.find((item) => item.id === id);
    const number = point && controlPointNumbers(points).get(point.id);
    if (point && number !== undefined) {
      const current = pointName(point.role, number);
      return reviewed && (reviewed.role !== point.role || reviewed.number !== number)
        ? `${current} (reviewed as ${pointName(reviewed.role, reviewed.number)})`
        : current;
    }
    return reviewed
      ? `${pointName(reviewed.role, reviewed.number)} (not in current points)`
      : "Point unavailable";
  }
  return finding.target.kind === "map" ? "Whole map" : "Historic map location";
}

/** Avoid repeating a point label already shown in the finding heading. */
export function findingDisplayText(finding: DisplayFinding): string {
  const text = formattedFindingText(finding.text);
  const match =
    /^(Reviewed draft position; current point may differ\.\s*)?(Fit|Check)\s+(?:Point\s+)?(\d+)\s*:\s*/i.exec(
      text
    );
  if (
    !match ||
    !finding.reviewedPoint ||
    match[2].toLowerCase() !== finding.reviewedPoint.role ||
    Number(match[3]) !== finding.reviewedPoint.number
  )
    return text;
  return (match[1] ?? "") + text.slice(match[0].length);
}
