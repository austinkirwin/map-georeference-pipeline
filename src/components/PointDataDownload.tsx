import { useEffect, useId, useState } from "react";
import type { GeoreferenceProject, GroundControlPoint } from "../domain/types";
import type { GeoreferenceAnalysis } from "../lib/georeference";
import { buildPointDataExport, SUGGESTION_REDACTION_LENGTH_ERROR } from "../lib/pointDataExport";
import { buildIssueReviewRequest } from "../lib/issueReviewRequest";
import {
  buildReviewSubmission,
  REVIEW_SUBMISSION_SIZE_ERROR,
  reviewSubmissionFileName
} from "../lib/reviewSubmission";
import type { SuggestionPin } from "../lib/suggestionPins";

interface PointDataDownloadProps {
  project: GeoreferenceProject;
  controlPoints: GroundControlPoint[];
  analysis: GeoreferenceAnalysis;
  hasPendingPoint?: boolean;
  hasPendingSuggestion?: boolean;
  isMovePending?: boolean;
  disabled?: boolean;
  issueNumber?: number;
  localReviewActive?: boolean;
  suggestionPins: SuggestionPin[];
}

export function PointDataDownload({
  project,
  controlPoints,
  analysis,
  hasPendingPoint = false,
  hasPendingSuggestion = false,
  isMovePending = false,
  disabled = false,
  issueNumber,
  localReviewActive = false,
  suggestionPins
}: PointDataDownloadProps) {
  const [message, setMessage] = useState("");
  const [submissionMessage, setSubmissionMessage] = useState("");
  const [issueRequestMessage, setIssueRequestMessage] = useState("");
  const [submissionIssue, setSubmissionIssue] = useState(issueNumber ? String(issueNumber) : "");
  const [round, setRound] = useState("1");
  const [preparing, setPreparing] = useState(false);
  const issueFieldId = useId();
  const roundFieldId = useId();

  useEffect(() => {
    setSubmissionIssue(issueNumber ? String(issueNumber) : "");
  }, [issueNumber, project.id]);

  function downloadPointData() {
    if (disabled || controlPoints.length === 0 || isMovePending || hasPendingSuggestion) return;
    let objectUrl: string | undefined;
    try {
      const data = buildPointDataExport(
        project,
        controlPoints,
        analysis,
        undefined,
        suggestionPins
      );
      objectUrl = URL.createObjectURL(
        new Blob([JSON.stringify(data, null, 2)], { type: "application/json" })
      );
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = project.id.replace(/[^a-zA-Z0-9_-]/g, "-") + "-point-data.json";
      document.body.appendChild(link);
      link.click();
      link.remove();
      const urlToRelease = objectUrl;
      window.setTimeout(() => URL.revokeObjectURL(urlToRelease), 1000);
      objectUrl = undefined;
      setMessage("Point data downloaded. Share the source image separately for map review.");
    } catch (error) {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      setMessage(
        error instanceof Error && error.message === SUGGESTION_REDACTION_LENGTH_ERROR
          ? SUGGESTION_REDACTION_LENGTH_ERROR
          : "The point data could not be downloaded. Please try again."
      );
    }
  }

  async function downloadReviewSubmission() {
    if (
      disabled ||
      controlPoints.length === 0 ||
      isMovePending ||
      hasPendingSuggestion ||
      preparing
    )
      return;
    const issueInput = submissionIssue.trim();
    if (
      issueInput &&
      (!/^[1-9]\d*$/.test(issueInput) || !Number.isSafeInteger(Number(issueInput)))
    ) {
      setSubmissionMessage("Enter a positive Issue number, or leave it blank.");
      return;
    }
    if (!/^[1-9]\d*$/.test(round) || Number(round) > 9999) {
      setSubmissionMessage("Enter a whole review round from 1 to 9999.");
      return;
    }
    setPreparing(true);
    setSubmissionMessage("Preparing the draft and checking the review image…");
    let objectUrl: string | undefined;
    try {
      // The digest identifies the bytes fetched at preparation time; it is
      // not a claim about an original archival scan or a mutable remote URL.
      let sha256: string | undefined;
      try {
        if (!window.crypto?.subtle) throw new Error("SHA-256 unavailable");
        const response = await fetch(project.historicMap.rawImageUrl);
        if (!response.ok) throw new Error("Review image unavailable");
        const bytes = await response.arrayBuffer();
        const digest = await window.crypto.subtle.digest("SHA-256", bytes);
        sha256 = Array.from(new Uint8Array(digest), (byte) =>
          byte.toString(16).padStart(2, "0")
        ).join("");
      } catch {
        // The submission remains usable for manual review; be explicit that
        // its source image identity must be verified separately.
      }
      const data = buildReviewSubmission({
        project,
        points: controlPoints,
        analysis,
        issueNumber: issueInput ? Number(issueInput) : undefined,
        round: Number(round),
        suggestionPins,
        image: { kind: localReviewActive ? "local-review-copy" : "repository-review-copy", sha256 }
      });
      objectUrl = URL.createObjectURL(
        new Blob([JSON.stringify(data, null, 2)], { type: "application/json" })
      );
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = reviewSubmissionFileName(project.id, Number(round));
      document.body.appendChild(link);
      link.click();
      link.remove();
      const urlToRelease = objectUrl;
      window.setTimeout(() => URL.revokeObjectURL(urlToRelease), 1000);
      objectUrl = undefined;
      setSubmissionMessage(
        sha256
          ? "Draft downloaded with a review-image checksum. The map image is separate; nothing was uploaded."
          : "Draft downloaded without an image checksum. Verify the review image separately; nothing was uploaded."
      );
    } catch (error) {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      setSubmissionMessage(
        error instanceof Error &&
          [REVIEW_SUBMISSION_SIZE_ERROR, SUGGESTION_REDACTION_LENGTH_ERROR].includes(error.message)
          ? error.message
          : "The review submission could not be prepared. Please try again."
      );
    } finally {
      setPreparing(false);
    }
  }

  async function prepareIssueReviewRequest() {
    if (
      disabled ||
      controlPoints.length === 0 ||
      isMovePending ||
      hasPendingSuggestion ||
      preparing
    )
      return;
    const issueInput = submissionIssue.trim();
    if (!/^[1-9]\d*$/.test(issueInput) || !Number.isSafeInteger(Number(issueInput))) {
      setIssueRequestMessage("Enter the Issue number before preparing a request.");
      return;
    }
    if (!/^[1-9]\d*$/.test(round) || Number(round) > 9999) {
      setIssueRequestMessage("Enter a whole review round from 1 to 9999.");
      return;
    }
    let request: string;
    try {
      request = buildIssueReviewRequest({
        project,
        points: controlPoints,
        analysis,
        issueNumber: Number(issueInput),
        reviewRound: Number(round),
        suggestionPins
      });
    } catch (error) {
      setIssueRequestMessage(
        error instanceof Error ? error.message : "Could not prepare the request."
      );
      return;
    }
    try {
      await navigator.clipboard.writeText(request);
      setIssueRequestMessage(
        "Copied. Review the text, paste it into the existing map Issue, and ask the Codex operator to process the queue."
      );
    } catch {
      const url = URL.createObjectURL(new Blob([request], { type: "text/markdown" }));
      try {
        const link = document.createElement("a");
        link.href = url;
        link.download = project.id + "-issue-review-request.md";
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        setIssueRequestMessage(
          "Clipboard unavailable. Review the downloaded request, paste it into the existing map Issue, and ask the Codex operator to process the queue."
        );
      } catch {
        URL.revokeObjectURL(url);
        setIssueRequestMessage("Could not copy or download the review request.");
      }
    }
  }

  return (
    <section className="panel point-data-download" aria-label="Download point data">
      <h2>Share point data</h2>
      <p className="panel-note">
        Download a draft JSON containing completed point pairs, roles and quality results. It does
        not include the map image; share that separately. Review the file before sharing because
        coordinates, labels and notes may be sensitive. Download stays in this browser.
      </p>
      {hasPendingPoint ? (
        <p className="panel-note">The unfinished point pair is not included in the download.</p>
      ) : null}
      {isMovePending ? (
        <p className="panel-note">Finish or cancel the active point move before downloading.</p>
      ) : null}
      {hasPendingSuggestion ? (
        <p className="panel-note" role="status">
          Save or cancel the open map suggestion before downloading or copying a review.
        </p>
      ) : null}
      {disabled ? (
        <p className="panel-note">Open a map successfully before downloading point data.</p>
      ) : null}
      <button
        className="text-button"
        disabled={disabled || controlPoints.length === 0 || isMovePending || hasPendingSuggestion}
        onClick={downloadPointData}
        type="button"
      >
        Download point data JSON
      </button>
      {message ? (
        <p className="panel-note" role="status">
          {message}
        </p>
      ) : null}
      <h3>Prepare a review round</h3>
      <p className="panel-note">
        Download a versioned draft to share with the Codex operator. The image is not included or
        uploaded. This does not post to GitHub, close the Issue, or approve points.
      </p>
      <p className="panel-note">
        The checksum uses image bytes fetched when you download; if a repository image changed since
        it was displayed, those bytes may differ. The draft captures completed points at the time
        you select the button.
      </p>
      <label className="field-label" htmlFor={issueFieldId}>
        Issue number (optional)
      </label>
      <input
        id={issueFieldId}
        disabled={preparing}
        inputMode="numeric"
        onChange={(event) => setSubmissionIssue(event.target.value)}
        type="text"
        value={submissionIssue}
      />
      <label className="field-label" htmlFor={roundFieldId}>
        Review round
      </label>
      <input
        id={roundFieldId}
        disabled={preparing}
        inputMode="numeric"
        onChange={(event) => setRound(event.target.value)}
        type="text"
        value={round}
      />
      <p className="panel-note">
        {suggestionPins.length} saved map{" "}
        {suggestionPins.length === 1 ? "suggestion" : "suggestions"} will be included with
        image-pixel coordinates. Omit secrets and private links, and review the file before sharing.
        No AI review is started automatically.
      </p>
      <button
        className="text-button"
        disabled={
          disabled ||
          controlPoints.length === 0 ||
          isMovePending ||
          hasPendingSuggestion ||
          preparing
        }
        onClick={() => void downloadReviewSubmission()}
        type="button"
      >
        {preparing ? "Preparing draft…" : "Download review submission JSON"}
      </button>
      {submissionMessage ? (
        <p className="panel-note" role="status">
          {submissionMessage}
        </p>
      ) : null}
      <p className="panel-note">
        Copy the current round and paste it as a comment in this map's existing Issue, then ask the
        Codex operator to process the queue. Nothing is posted or run automatically. The image is
        not included; share an authorized copy separately. Public Issues and Action outputs may
        expose coordinates and suggestions, so only post information suitable for that audience.
      </p>
      <button
        className="text-button"
        disabled={
          disabled ||
          controlPoints.length === 0 ||
          isMovePending ||
          hasPendingSuggestion ||
          preparing
        }
        onClick={() => void prepareIssueReviewRequest()}
        type="button"
      >
        Copy Issue review request
      </button>
      {issueRequestMessage ? (
        <p className="panel-note" role="status">
          {issueRequestMessage}
        </p>
      ) : null}
    </section>
  );
}
