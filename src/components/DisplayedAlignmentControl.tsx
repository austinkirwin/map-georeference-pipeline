interface DisplayedAlignmentControlProps {
  showCandidate: boolean;
  candidateVisible: boolean;
  applicableToCurrentPoints: boolean;
  draftWarning?: string;
  disabled: boolean;
  onShowCandidate: () => void;
  onShowWorking: () => void;
}

/** Switching the displayed alignment never applies a proposed revision. */
export function DisplayedAlignmentControl({
  showCandidate,
  candidateVisible,
  applicableToCurrentPoints,
  draftWarning,
  disabled,
  onShowCandidate,
  onShowWorking
}: DisplayedAlignmentControlProps) {
  return (
    <div className="workspace-draft-selector" role="group" aria-label="Displayed alignment">
      <strong>Displayed alignment</strong>
      <button
        type="button"
        aria-pressed={showCandidate}
        disabled={disabled}
        onClick={onShowCandidate}
      >
        AI draft preview
      </button>
      <button
        type="button"
        aria-pressed={!showCandidate}
        disabled={disabled}
        onClick={onShowWorking}
      >
        Your working points
      </button>
      <p className="workspace-draft-status" role="status">
        {candidateVisible
          ? applicableToCurrentPoints
            ? "Read-only AI draft. Add suggestion pins, or apply the revision before editing points."
            : "Read-only AI draft. Add suggestion pins; restore submitted points before applying."
          : "Your working points are unchanged."}
      </p>
      {draftWarning ? (
        <p className="workspace-draft-warning" role="status">
          {draftWarning}
        </p>
      ) : null}
    </div>
  );
}
