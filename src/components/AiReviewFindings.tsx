import { useEffect, useRef } from "react";
import type { GroundControlPoint } from "../domain/types";
import type { RevisionFinding } from "../lib/reviewRevision";
import type { ReviewerFinding } from "../lib/reviewerFindings";
import { findingDisplayText, findingLocationLabel } from "../lib/displayFinding";

interface AiReviewFindingsProps {
  findings: RevisionFinding[];
  reviewerFindings?: ReviewerFinding[];
  reviewerWarning?: string;
  draftWarning?: string;
  controlPoints: GroundControlPoint[];
  transformAvailable: boolean;
  selectedId?: string;
  onSelect: (finding: RevisionFinding) => void;
}

/** Draft observations are displayed as text; their coordinates are not approvals. */
export function AiReviewFindings({
  findings,
  reviewerFindings = [],
  reviewerWarning,
  draftWarning,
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
  return (
    <>
      <section className="panel ai-review-findings" aria-label="AI review findings">
        <h2>AI review findings</h2>
        {draftWarning ? (
          <p className="review-submit-feedback is-warning" role="status">
            {draftWarning}
          </p>
        ) : null}
        {!transformAvailable && visibleFindings.length > 0 ? (
          <p className="panel-note">Findings are listed below; markers need a usable fit.</p>
        ) : null}
        {findings.length > visibleFindings.length ? (
          <p className="panel-note">Only the first 100 findings are displayed.</p>
        ) : null}
        {visibleFindings.length === 0 ? (
          <p className="panel-note">
            {reviewerFindings.length > 0 ? (
              "No AI findings in this review."
            ) : (
              <>
                No AI findings loaded. Open the picker link from the map Issue, then check{" "}
                <strong>Preview a proposed point revision</strong> near the top of this page. If
                needed, load the review and explicitly apply the verified draft before returning to
                Compare points. Applying a draft does not approve its points.
              </>
            )}
          </p>
        ) : (
          <ol className="overlay-suggestion-list ai-findings-list" aria-label="AI findings">
            {visibleFindings.map((finding, index) => {
              const locationLabel = findingLocationLabel(finding, controlPoints);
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
                      <span className="overlay-suggestion-comment">
                        {findingDisplayText(finding)}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        )}
      </section>
      <section className="panel reviewer-pin-findings" aria-label="Reviewer pins">
        <h2>Reviewer pins</h2>
        {reviewerWarning ? (
          <p className="panel-note" role="status">
            {reviewerWarning}
          </p>
        ) : null}
        {!transformAvailable && reviewerFindings.length > 0 ? (
          <p className="panel-note">Pins are listed below; markers need a usable fit.</p>
        ) : null}
        {reviewerFindings.length === 0 ? (
          <p className="panel-note">No reviewer pins loaded.</p>
        ) : (
          <ol className="overlay-suggestion-list ai-findings-list" aria-label="Reviewer pins">
            {reviewerFindings.map((finding) => (
              <li key={finding.id}>
                <button
                  ref={(element) => {
                    if (element) buttons.current.set(finding.id, element);
                    else buttons.current.delete(finding.id);
                  }}
                  type="button"
                  className="overlay-suggestion-item ai-finding-item reviewer-finding-item"
                  aria-pressed={selectedId === finding.id}
                  onClick={() => onSelect(finding)}
                >
                  <span className="ai-finding-number reviewer-finding-number" aria-hidden="true">
                    R{finding.reviewerPinNumber}
                  </span>
                  <span>
                    <strong>Reviewer pin {finding.reviewerPinNumber}</strong>
                    <span className="overlay-suggestion-comment">{finding.text}</span>
                  </span>
                </button>
              </li>
            ))}
          </ol>
        )}
      </section>
    </>
  );
}
