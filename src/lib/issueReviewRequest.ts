import type { GeoreferenceProject, GroundControlPoint } from "../domain/types";
import type { GeoreferenceAnalysis } from "./georeference";
import { buildPointDataExport, redactExportText } from "./pointDataExport";
import { MAX_REVIEW_GUIDANCE_LENGTH } from "./reviewSubmission";
import { formatIssueLandmarkRecord } from "./reviewExports";
import type { SuggestionPin } from "./suggestionPins";

interface IssueReviewRequestInput {
  project: GeoreferenceProject;
  points: GroundControlPoint[];
  analysis: GeoreferenceAnalysis;
  issueNumber: number;
  reviewRound?: number;
  requestAiControlPoints?: boolean;
  reviewerGuidance?: string;
  suggestionPins?: SuggestionPin[];
}

/** Prepare an Issue comment for a human to review and post; this does not post it. */
export function buildIssueReviewRequest({
  project,
  points,
  analysis,
  issueNumber,
  reviewRound = 1,
  requestAiControlPoints = false,
  reviewerGuidance,
  suggestionPins = []
}: IssueReviewRequestInput): string {
  if (!Number.isSafeInteger(issueNumber) || issueNumber < 1) {
    throw new Error("A valid Issue number is required for an Issue review request.");
  }
  if (!/^[a-z0-9][a-z0-9-]{1,80}$/.test(project.id)) {
    throw new Error("A valid map ID is required for an Issue review request.");
  }
  if (!Number.isSafeInteger(reviewRound) || reviewRound < 1 || reviewRound > 9999) {
    throw new Error("Review round must be a whole number from 1 to 9999.");
  }
  if (typeof requestAiControlPoints !== "boolean") {
    throw new Error("The AI landmark proposal option must be true or false.");
  }
  if (reviewerGuidance !== undefined && reviewerGuidance.length > MAX_REVIEW_GUIDANCE_LENGTH) {
    throw new Error(`Review suggestions must be at most ${MAX_REVIEW_GUIDANCE_LENGTH} characters.`);
  }

  const exported = buildPointDataExport(project, points, analysis, undefined, suggestionPins);
  const safeProject = { ...project, title: escapeText(exported.map.title) };
  const safePoints: GroundControlPoint[] = exported.controlPoints.map((point) => ({
    ...point,
    label: escapeText(point.label)
  }));
  const safeAnalysis = {
    ...analysis,
    residualMetersByPointId: exported.provisionalAnalysis.residualMetersByPointId
  };
  const landmarkRecord = formatIssueLandmarkRecord(
    safeProject,
    safePoints,
    safeAnalysis,
    issueNumber
  );
  const markerEnd = landmarkRecord.indexOf("\n");
  const suggestions = reviewerGuidance?.trim();
  const pinNumbers = new Map(exported.suggestionPins.map((pin, index) => [pin.id, index + 1]));
  const pinLines = exported.suggestionPins.map((pin, index) => {
    const linked = (pin.linkedPinIds ?? []).map((id) => `Pin ${pinNumbers.get(id)}`).join(", ");
    const scope =
      pin.scope === "map" ? "entire map; anchor " : pin.scope === "area" ? "small area; " : "";
    return `- Pin ${index + 1}, ${scope}historic image pixel (${pin.historicPixel.x}, ${pin.historicPixel.y})${pin.requestLocalWarp ? "; local warp assessment requested" : ""}${linked ? `; linked to ${linked}` : ""}: ${escapeText(pin.comment).replaceAll("\n", " ")}`;
  });
  const section = [
    "",
    `**Review round:** ${reviewRound}`,
    ...(requestAiControlPoints
      ? [
          "",
          "**AI landmark proposal requested:** Suggest evidence-backed landmark pairs, recording uncertainty and keeping fit and independent check points separate. A human must review and explicitly apply any proposed changes."
        ]
      : []),
    "",
    "## Reviewer suggestions for the textual review",
    "",
    suggestions ? escapeText(suggestions) : "No general suggestion supplied.",
    ...(pinLines.length ? ["", "### Pinned map suggestions", "", ...pinLines] : []),
    "",
    "The image is not included in this request. The current automated review assesses text only.",
    "Modern coordinates are longitude and latitude in WGS84 (EPSG:4326).",
    "Residuals are EPSG:3857 projected metres, not ground distances.",
    ""
  ].join("\n");
  const result =
    landmarkRecord.slice(0, markerEnd) + "\n" + section + landmarkRecord.slice(markerEnd);
  // The existing workflow only reads the first 16,000 characters of an Issue comment.
  if (result.length > 16000) {
    throw new Error(
      "The review request exceeds the 16,000-character Issue review limit. Shorten or remove some pin comments and try again."
    );
  }
  return result;
}

/** Escape markup and mentions after best-effort removal of links and credentials. */
function escapeText(value: string): string {
  return redactExportText(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("@", "&#64;")
    .replace(/\r\n?/g, "\n");
}
