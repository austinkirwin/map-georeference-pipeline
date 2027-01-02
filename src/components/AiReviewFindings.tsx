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
  completedFindingIds?: readonly string[];
  onToggleFinding?: (findingId: string, completed: boolean) => void;
  onClearCompleted?: () => void;
  progressPersistence?: "persistent" | "session";
  navigationEnabled?: boolean;
  showAiFindings?: boolean;
  showReviewerFindings?: boolean;
  title?: string;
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
  onSelect,
  completedFindingIds = [],
  onToggleFinding,
  onClearCompleted,
  progressPersistence = "session",
  navigationEnabled = true,
  showAiFindings = true,
  showReviewerFindings = true,
  title = "AI review findings"
}: AiReviewFindingsProps) {
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  useEffect(() => {
    if (selectedId) buttons.current.get(selectedId)?.scrollIntoView({ block: "nearest" });
  }, [selectedId]);

  const visibleFindings = findings.slice(0, 100);
  return (
    <>
      {showAiFindings ? (
        <section className="panel ai-review-findings" aria-label="AI review findings">
          <h2>{title}</h2>
          {draftWarning ? (
            <p className="review-submit-feedback is-warning" role="status">
              {draftWarning}
            </p>
          ) : null}
          {!transformAvailable && visibleFindings.length > 0 ? (
            <p className="panel-note">Findings are listed below; markers need a usable fit.</p>
          ) : null}
          {visibleFindings.length > 0 ? (
            <div className="ai-findings-progress">
              <p className="panel-note">
                {progressPersistence === "persistent"
                  ? "Checkmarks are saved in this browser when storage is available."
                  : "Checkmarks stay in this session."}{" "}
                They do not approve points or submit a review.
              </p>
              {completedFindingIds.length > 0 && onClearCompleted ? (
                <button type="button" className="ai-findings-clear" onClick={onClearCompleted}>
                  Clear checkmarks
                </button>
              ) : null}
            </div>
          ) : null}
          {!navigationEnabled && visibleFindings.length > 0 ? (
            <p className="panel-note">Use the comparison map to locate findings.</p>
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
                  needed, load the review and explicitly apply the verified draft before editing its
                  points. Applying a draft does not approve its points.
                </>
              )}
            </p>
          ) : (
            <ol className="overlay-suggestion-list ai-findings-list" aria-label="AI findings">
              {visibleFindings.map((finding, index) => {
                const locationLabel = findingLocationLabel(finding, controlPoints);
                const contents = (
                  <>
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
                  </>
                );
                return (
                  <li key={finding.id} className="ai-finding-row">
                    {navigationEnabled ? (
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
                        {contents}
                      </button>
                    ) : (
                      <div className="overlay-suggestion-item ai-finding-item ai-finding-static">
                        {contents}
                      </div>
                    )}
                    <label className="ai-finding-check">
                      <input
                        type="checkbox"
                        aria-label={`Mark AI finding ${index + 1} complete`}
                        checked={completedFindingIds.includes(finding.id)}
                        disabled={!onToggleFinding}
                        onChange={(event) => onToggleFinding?.(finding.id, event.target.checked)}
                      />
                      <span>Done</span>
                    </label>
                  </li>
                );
              })}
            </ol>
          )}
        </section>
      ) : null}
      {showReviewerFindings ? (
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
                      <strong>
                        Reviewer pin {finding.reviewerPinNumber} ·{" "}
                        {finding.scope === "map" ? "Entire map" : "Small area"}
                      </strong>
                      <span className="overlay-suggestion-comment">{finding.text}</span>
                      {finding.requestLocalWarp ? (
                        <span className="overlay-suggestion-comment">
                          Local warp assessment requested
                        </span>
                      ) : null}
                      {finding.linkedPinNumbers?.length ? (
                        <span className="overlay-suggestion-comment">
                          Connected to reviewer{" "}
                          {finding.linkedPinNumbers.length === 1 ? "pin" : "pins"}{" "}
                          {finding.linkedPinNumbers.join(", ")}
                        </span>
                      ) : null}
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          )}
        </section>
      ) : null}
    </>
  );
}
