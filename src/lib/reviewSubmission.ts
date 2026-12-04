import type { GeoreferenceProject, GroundControlPoint } from "../domain/types";
import type { GeoreferenceAnalysis } from "./georeference";
import { buildPointDataExport, redactExportText } from "./pointDataExport";

export const MAX_REVIEW_GUIDANCE_LENGTH = 2000;

interface ReviewSubmissionInput {
  project: GeoreferenceProject;
  points: GroundControlPoint[];
  analysis: GeoreferenceAnalysis;
  issueNumber?: number;
  round: number;
  image: { kind: "repository-review-copy" | "local-review-copy"; sha256?: string };
  reviewerGuidance?: string;
  createdAt?: string;
}

/** Build a draft handoff without embedding the map image or any runtime URLs. */
export function buildReviewSubmission({
  project,
  points,
  analysis,
  issueNumber,
  round,
  image,
  reviewerGuidance,
  createdAt = new Date().toISOString()
}: ReviewSubmissionInput) {
  assertMapId(project.id);
  assertRound(round);
  if (issueNumber !== undefined && (!Number.isSafeInteger(issueNumber) || issueNumber < 1)) {
    throw new Error("Issue number must be a positive whole number.");
  }
  if (image.kind !== "repository-review-copy" && image.kind !== "local-review-copy") {
    throw new Error("Unknown review image type.");
  }
  if (image.sha256 !== undefined && !/^[a-f0-9]{64}$/i.test(image.sha256)) {
    throw new Error("Image SHA-256 must be a 64-character hexadecimal digest.");
  }
  if (!Number.isFinite(Date.parse(createdAt))) {
    throw new Error("Submission timestamp must be a valid date.");
  }
  if (
    reviewerGuidance !== undefined &&
    (typeof reviewerGuidance !== "string" || reviewerGuidance.length > MAX_REVIEW_GUIDANCE_LENGTH)
  ) {
    throw new Error(`Review suggestions must be at most ${MAX_REVIEW_GUIDANCE_LENGTH} characters.`);
  }
  const guidance = reviewerGuidance?.trim();
  return {
    format: "map-georeference-review-submission",
    version: "1.0",
    status: "draft",
    mapId: project.id,
    issueNumber: issueNumber ?? null,
    round,
    createdAt,
    ...(guidance ? { reviewerGuidance: redactExportText(guidance) } : {}),
    image: {
      kind: image.kind,
      sha256: image.sha256?.toLowerCase() ?? null,
      note: "Image is not included; share an authorized copy separately. The digest, when provided, describes bytes fetched when this draft was prepared, which may differ from a previously displayed image."
    },
    pointData: buildPointDataExport(project, points, analysis, createdAt)
  };
}

export function reviewSubmissionFileName(mapId: string, round: number): string {
  assertMapId(mapId);
  assertRound(round);
  return `${mapId}-review-round-${round}.json`;
}

function assertMapId(id: string) {
  if (!/^[a-z0-9][a-z0-9-]{1,80}$/.test(id)) {
    throw new Error("Map ID must use lowercase letters, numbers, and hyphens.");
  }
}

function assertRound(round: number) {
  if (!Number.isSafeInteger(round) || round < 1 || round > 9999) {
    throw new Error("Review round must be a whole number from 1 to 9999.");
  }
}
