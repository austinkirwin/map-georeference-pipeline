import type { RevisionFinding } from "./reviewRevision";
import { validateSuggestionPins, type SuggestionPin } from "./suggestionPins";

/** A reviewer comment from the verified source submission. */
export interface ReviewerFinding extends RevisionFinding {
  origin: "reviewer";
  reviewerPinNumber: number;
  scope?: "area" | "map";
  requestLocalWarp?: boolean;
  linkedPinNumbers?: number[];
}

export interface SeparatedReviewerFindings {
  aiFindings: RevisionFinding[];
  reviewerFindings: ReviewerFinding[];
  warning?: string;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function samePins(first: SuggestionPin[], second: SuggestionPin[]): boolean {
  return (
    first.length === second.length &&
    first.every((pin, index) => {
      const other = second[index];
      return (
        pin.id === other.id &&
        pin.comment === other.comment &&
        pin.historicPixel.x === other.historicPixel.x &&
        pin.historicPixel.y === other.historicPixel.y &&
        (pin.scope ?? "area") === (other.scope ?? "area") &&
        (pin.requestLocalWarp ?? false) === (other.requestLocalWarp ?? false) &&
        JSON.stringify(pin.linkedPinIds ?? []) === JSON.stringify(other.linkedPinIds ?? [])
      );
    })
  );
}

/**
 * Source must already have passed the revision's source/image checksum checks.
 * AI findings are untrusted and are never considered reviewer-authored by ID alone.
 */
export function separateReviewerFindings(
  source: unknown,
  findings: RevisionFinding[],
  width: number,
  height: number
): SeparatedReviewerFindings {
  const unchanged = { aiFindings: findings, reviewerFindings: [] };
  if (!record(source))
    return { ...unchanged, warning: "Reviewer pins could not be verified in the source review." };
  const nested = record(source.pointData) ? source.pointData.suggestionPins : undefined;
  const top = source.suggestionPins;
  if (top === undefined && nested === undefined) return unchanged;

  let pins: SuggestionPin[];
  try {
    const topPins = top === undefined ? undefined : validateSuggestionPins(top, width, height);
    const nestedPins =
      nested === undefined ? undefined : validateSuggestionPins(nested, width, height);
    if (topPins && nestedPins && !samePins(topPins, nestedPins)) throw new Error();
    pins = topPins ?? nestedPins ?? [];
  } catch {
    return { ...unchanged, warning: "Reviewer pins could not be verified in the source review." };
  }

  const aiFindings = findings.filter((finding) => {
    const match = /^reviewer-pin-([1-9][0-9]*)$/.exec(finding.id);
    if (!match) return true;
    const number = Number(match[1]);
    const pin = Number.isSafeInteger(number) ? pins[number - 1] : undefined;
    return !(
      pin &&
      ((finding.target.kind === "pixel" &&
        finding.target.historicPixel.x === pin.historicPixel.x &&
        finding.target.historicPixel.y === pin.historicPixel.y) ||
        (pin.scope === "map" && finding.target.kind === "map")) &&
      finding.text === `Reviewer pin ${number}: ${pin.comment}`
    );
  });

  // UI-only IDs remain distinct from AI IDs, including malicious collisions.
  const occupied = new Set(findings.map((finding) => finding.id));
  const pinNumbers = new Map(pins.map((pin, index) => [pin.id, index + 1]));
  const reviewerFindings = pins.map((pin, index): ReviewerFinding => {
    let id = `source-reviewer-pin:${pin.id}`;
    while (occupied.has(id)) id += "_";
    occupied.add(id);
    return {
      id,
      origin: "reviewer",
      text: pin.comment,
      target:
        pin.scope === "map"
          ? { kind: "map" }
          : { kind: "pixel", historicPixel: { ...pin.historicPixel } },
      reviewerPinNumber: index + 1,
      ...(pin.scope ? { scope: pin.scope } : {}),
      ...(pin.requestLocalWarp ? { requestLocalWarp: true } : {}),
      ...(pin.linkedPinIds?.length
        ? { linkedPinNumbers: pin.linkedPinIds.map((id) => pinNumbers.get(id)!) }
        : {})
    };
  });
  return { aiFindings, reviewerFindings };
}
