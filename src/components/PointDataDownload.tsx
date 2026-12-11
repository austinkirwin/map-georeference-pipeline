import { useEffect, useId, useRef, useState } from "react";
import type { GeoreferenceProject, GroundControlPoint } from "../domain/types";
import type { GeoreferenceAnalysis } from "../lib/georeference";
import { buildPointDataExport, SUGGESTION_REDACTION_LENGTH_ERROR } from "../lib/pointDataExport";
import { buildIssueReviewRequest } from "../lib/issueReviewRequest";
import {
  clearCommentAttempt,
  hasUnresolvedCommentAttempt,
  markCommentAttempt,
  unresolvedCommentTarget
} from "../lib/commentHandoff";
import {
  forgetPersistentReviewToken,
  postGitHubReview,
  readReviewToken,
  savePersistentReviewToken,
  watchPersistentReviewToken
} from "../lib/githubReview";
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
  const [posting, setPosting] = useState(false);
  const [postMessage, setPostMessage] = useState("");
  const [tokenInput, setTokenInput] = useState("");
  const [tokenSaved, setTokenSaved] = useState(() => {
    if (typeof window === "undefined") return false;
    try {
      return Boolean(readReviewToken(window.localStorage));
    } catch {
      return false;
    }
  });
  const [needsIssueCheck, setNeedsIssueCheck] = useState(() => {
    if (typeof window === "undefined") return false;
    try {
      return hasUnresolvedCommentAttempt(window.sessionStorage);
    } catch {
      return true;
    }
  });
  const [unresolvedTarget, setUnresolvedTarget] = useState(() => {
    if (typeof window === "undefined") return undefined;
    try {
      return unresolvedCommentTarget(window.sessionStorage);
    } catch {
      return undefined;
    }
  });
  const postingRef = useRef(false);
  const repository = import.meta.env.VITE_GITHUB_REPOSITORY;
  const issueFieldId = useId();
  const roundFieldId = useId();
  const tokenFieldId = useId();

  useEffect(() => {
    setSubmissionIssue(issueNumber ? String(issueNumber) : "");
  }, [issueNumber, project.id]);

  useEffect(() => {
    try {
      return watchPersistentReviewToken(window.localStorage, window, setTokenSaved);
    } catch {
      setTokenSaved(false);
    }
  }, []);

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

  function acknowledgeIssueCheck() {
    try {
      clearCommentAttempt(window.sessionStorage);
      setNeedsIssueCheck(false);
      setUnresolvedTarget(undefined);
      setPostMessage(
        "The previous attempt was cleared. If its comment is already present, update the label in GitHub rather than submitting it again."
      );
    } catch {
      setPostMessage(
        "Browser session storage is unavailable. Use the copy option until it is restored."
      );
    }
  }

  function storeToken() {
    if (postingRef.current) return;
    try {
      savePersistentReviewToken(window.localStorage, tokenInput, () => window.sessionStorage);
      setTokenInput("");
      setTokenSaved(true);
      setPostMessage("Token saved in this browser. Use Forget token to remove it.");
    } catch {
      setPostMessage("Could not save the token. Check its format and browser storage permissions.");
    }
  }

  function forgetToken() {
    if (postingRef.current) return;
    try {
      forgetPersistentReviewToken(window.localStorage, () => window.sessionStorage);
      setTokenInput("");
      setTokenSaved(false);
      setPostMessage("Saved token removed from this browser.");
    } catch {
      setPostMessage("Could not remove the token. Clear this site's browser storage to remove it.");
    }
  }

  async function postIssueReviewRequest() {
    if (
      !repository ||
      disabled ||
      controlPoints.length === 0 ||
      hasPendingPoint ||
      isMovePending ||
      hasPendingSuggestion ||
      preparing ||
      postingRef.current ||
      needsIssueCheck ||
      !tokenSaved
    )
      return;
    const issueInput = submissionIssue.trim();
    if (!/^[1-9]\d*$/.test(issueInput) || !Number.isSafeInteger(Number(issueInput))) {
      setPostMessage("Enter the Issue number before posting.");
      return;
    }
    if (!/^[1-9]\d*$/.test(round) || Number(round) > 9999) {
      setPostMessage("Enter a whole review round from 1 to 9999.");
      return;
    }
    let comment: string;
    try {
      comment = buildIssueReviewRequest({
        project,
        points: controlPoints,
        analysis,
        issueNumber: Number(issueInput),
        reviewRound: Number(round),
        suggestionPins
      });
    } catch (error) {
      setPostMessage(error instanceof Error ? error.message : "Could not prepare the review.");
      return;
    }
    let token: string | undefined;
    try {
      token = readReviewToken(window.localStorage);
      if (!token) {
        setTokenSaved(false);
        setPostMessage("Enter and save your GitHub token before posting.");
        return;
      }
      markCommentAttempt(window.sessionStorage, {
        mapId: project.id,
        issueNumber: Number(issueInput)
      });
      setUnresolvedTarget({ mapId: project.id, issueNumber: Number(issueInput) });
    } catch {
      setNeedsIssueCheck(true);
      setPostMessage(
        "A previous attempt needs checking, or browser session storage is unavailable."
      );
      return;
    }
    postingRef.current = true;
    setPosting(true);
    setPostMessage("Posting the review comment and updating the Issue label…");
    try {
      const result = await postGitHubReview({
        repository,
        mapId: project.id,
        issueNumber: Number(issueInput),
        comment,
        token
      });
      if (result.status === "unknown" || result.status === "posted-label-incomplete") {
        setNeedsIssueCheck(true);
        setPostMessage(
          result.status === "unknown"
            ? "The outcome is unknown. Check the Issue for the comment before submitting again."
            : "The comment was posted, but its Issue label could not be updated. Check the Issue and update its label; do not post the comment again."
        );
      } else {
        try {
          clearCommentAttempt(window.sessionStorage);
          setUnresolvedTarget(undefined);
        } catch {
          setNeedsIssueCheck(true);
        }
        setPostMessage(
          result.status === "posted"
            ? "Review posted and the Issue marked changes requested. A Codex operator must still process it."
            : "The review was not posted. Check your token, Issue access, map ID and review text for credentials."
        );
      }
    } catch {
      setNeedsIssueCheck(true);
      setPostMessage(
        "The outcome is unknown. Check the Issue for the comment before submitting again."
      );
    } finally {
      postingRef.current = false;
      setPosting(false);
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
        <p className="panel-note">
          The unfinished point pair is not included in downloads. Finish or cancel it before
          posting.
        </p>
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
      <h3>Post to the map Issue</h3>
      <p className="panel-note">
        Enter your own GitHub personal access token with Issues read and write access to this
        repository. Saving keeps the token in this browser's local storage across tabs and browser
        restarts until you use Forget token or clear site data. Scripts on this browser origin and
        browser extensions may be able to read it; use a restricted token and a trusted browser.
        Never put the token in comments, URLs, or map files.
      </p>
      <label className="field-label" htmlFor={tokenFieldId}>
        GitHub personal access token
      </label>
      <input
        id={tokenFieldId}
        type="password"
        autoComplete="off"
        spellCheck={false}
        value={tokenInput}
        disabled={posting}
        onChange={(event) => setTokenInput(event.target.value)}
      />
      <div className="button-row">
        <button
          className="text-button"
          disabled={posting || !tokenInput}
          onClick={storeToken}
          type="button"
        >
          Save token in this browser
        </button>
        <button className="text-button" disabled={posting} onClick={forgetToken} type="button">
          Forget token
        </button>
      </div>
      <p className="panel-note">
        {tokenSaved ? "A token is saved in this browser." : "No token is saved in this browser."}
      </p>
      <p className="panel-note">
        Post this round as a comment on the existing Issue and mark it changes requested. The image
        is not included; share an authorized copy separately. Public Issues expose comments,
        coordinates and suggestions to their audience. A Codex operator must still process the
        queue.
      </p>
      {!repository ? (
        <p className="panel-note">
          Posting requires a configured GitHub repository. You can still copy the request below.
        </p>
      ) : null}
      <button
        className="primary-button"
        disabled={
          !repository ||
          !tokenSaved ||
          disabled ||
          controlPoints.length === 0 ||
          hasPendingPoint ||
          isMovePending ||
          hasPendingSuggestion ||
          preparing ||
          posting ||
          needsIssueCheck
        }
        onClick={postIssueReviewRequest}
        type="button"
      >
        {posting ? "Posting review…" : "Post review to Issue"}
      </button>
      {needsIssueCheck ? (
        <div className="panel-note" role="status">
          <p>
            {unresolvedTarget
              ? `Check Issue #${unresolvedTarget.issueNumber} for map ${unresolvedTarget.mapId}, including its comment and changes-requested label, before allowing another submission.`
              : "Check the Issue for the previous comment and changes-requested label before allowing another submission."}
          </p>
          <button className="text-button" onClick={acknowledgeIssueCheck} type="button">
            I checked the Issue
          </button>
        </div>
      ) : null}
      {postMessage ? (
        <p className="panel-note" role="status">
          {postMessage}
        </p>
      ) : null}
      <p className="panel-note">
        Or copy the request and paste it yourself. Copying does not post or start Codex.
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
