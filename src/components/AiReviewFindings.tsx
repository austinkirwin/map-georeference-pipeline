import { useEffect, useRef } from "react";
import type { GroundControlPoint } from "../domain/types";
import { controlPointNumbers } from "../lib/controlPointNumbers";
import type { RevisionFinding } from "../lib/reviewRevision";

interface AiReviewFindingsProps {
  findings: RevisionFinding[];
  controlPoints: GroundControlPoint[];
  transformAvailable: boolean;
  selectedId?: string;
  onSelect: (finding: RevisionFinding) => void;
}

/** Draft observations are displayed as text; their coordinates are not approvals. */
export function AiReviewFindings({
  findings,
  controlPoints,
  transformAvailable,
  selectedId,
  onSelect
}: AiReviewFindingsProps) {
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  useEffect(() => {
    if (selectedId) buttons.current.get(selectedId)?.scrollIntoView({ block: "nearest" });
  }, [selectedId]);

  const visibleFindings = findings.slice(0, 100);
  const pointNumbers = controlPointNumbers(controlPoints);
  return (
    <section className="panel ai-review-findings" aria-label="AI review findings">
      <h2>AI review findings</h2>
      {!transformAvailable && visibleFindings.length > 0 ? (
        <p className="panel-note">Findings are listed below; markers need a usable fit.</p>
      ) : null}
      {findings.length > visibleFindings.length ? (
        <p className="panel-note">Only the first 100 findings are displayed.</p>
      ) : null}
      {visibleFindings.length === 0 ? (
        <p className="panel-note">
          No AI findings loaded. Open the picker link from the follow-up review Issue, then check{" "}
          <strong>Preview a proposed point revision</strong> near the top of this page. If needed,
          load the review and explicitly apply the verified draft before returning to Compare
          points. Applying a draft does not approve its points.
        </p>
      ) : (
        <ol className="overlay-suggestion-list ai-findings-list" aria-label="AI findings">
          {visibleFindings.map((finding, index) => {
            const target = finding.target;
            const point =
              target.kind === "point"
                ? controlPoints.find((item) => item.id === target.pointId)
                : undefined;
            const locationLabel =
              target.kind === "map"
                ? "Whole map"
                : target.kind === "pixel"
                  ? "Historic map location"
                  : point
                    ? `${point.role === "fit" ? "Fit" : "Check"} ${pointNumbers.get(point.id) ?? "?"}`
                    : "Point unavailable";
            return (
              <li key={finding.id}>
                <button
                  ref={(element) => {
                    if (element) buttons.current.set(finding.id, element);
                    else buttons.current.delete(finding.id);
                  }}
                  type="button"
                  className="overlay-suggestion-item ai-finding-item"
                  aria-pressed={selectedId === finding.id}
                  onClick={() => onSelect(finding)}
                >
                  <span className="ai-finding-number" aria-hidden="true">
                    A{index + 1}
                  </span>
                  <span>
                    <strong>
                      AI finding {index + 1} · {locationLabel}
                    </strong>
                    <span className="overlay-suggestion-comment">{finding.text}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
