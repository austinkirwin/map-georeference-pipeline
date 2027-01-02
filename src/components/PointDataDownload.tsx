import { useEffect, useId, useRef, useState } from "react";
import type { GeoreferenceProject, GroundControlPoint } from "../domain/types";
import type { GeoreferenceAnalysis } from "../lib/georeference";
import type { PiecewiseWarp } from "../lib/piecewiseWarp";
import { buildPointDataExport, SUGGESTION_REDACTION_LENGTH_ERROR } from "../lib/pointDataExport";
import { buildIssueReviewRequest } from "../lib/issueReviewRequest";
import {
  forgetPersistentReviewToken,
  markGitHubReview,
  readReviewToken,
  savePersistentReviewToken,
  watchPersistentReviewToken,
  type GitHubReviewResult
} from "../lib/githubReview";
import {
  buildReviewSubmission,
  REVIEW_SUBMISSION_SIZE_ERROR,
  reviewSubmissionFileName
} from "../lib/reviewSubmission";
import type { SuggestionPin } from "../lib/suggestionPins";
import type { RoadCandidateCapture } from "../lib/roadCandidateCapture";
import { readReviewSubmissionFile } from "../lib/githubReviewStorage";

type FeedbackKind = "neutral" | "success" | "warning" | "error";
const WARP_IMAGE_MISMATCH =
  "The draft transformation does not match the current review image. Reload the review before submitting.";
type ReviewTarget = "changes-requested" | "approved";

/** Confirm a visible AI proposal without applying or approving its points. */
export function confirmAiDraftSubmission(
  usingPreview: boolean,
  hasWarning: boolean,
  confirm: (message: string) => boolean
): boolean {
  if (!usingPreview) return true;
  return confirm(
    "Submit the displayed AI draft's points and your saved suggestion pins for review? " +
      "Your separate working points will not be submitted or changed. " +
      "The AI draft remains unapproved." +
      (hasWarning ? " This draft may be based on an earlier submission; verify it first." : "")
  );
}

/** Approval is a human decision about the saved research snapshot only. */
export function confirmReviewApproval(
  mapId: string,
  issue: number,
  usingPreview: boolean,
  hasWarning: boolean,
  aiRequested: boolean,
  confirm: (message: string) => boolean
): boolean {
  const points = usingPreview
    ? "the displayed AI draft's points and your saved suggestion pins (not your separate working points)"
    : "your displayed working points and saved suggestion pins";
  return confirm(
    `Approve the current review for ${mapId}, Issue #${issue}? ` +
      `This saves ${points} and marks the Issue approved. ` +
      "The Issue stays open; this does not start processing or establish a zoning determination." +
      " The checksum identifies fetched image bytes; if the source changed they may differ from what you saw. Later file edits can make the approval label stale." +
      (hasWarning ? " The AI draft may be based on an earlier submission; verify it first." : "") +
      (aiRequested ? " The request for further AI points will not be included." : "")
  );
}

/** Preserve the origin and verification status when exporting displayed AI points. */
export function aiDraftSubmissionGuidance(
  usingPreview: boolean,
  hasWarning: boolean,
  revisionSha256?: string
): string | undefined {
  if (!usingPreview) return undefined;
  return (
    "Reviewer selected the displayed AI draft points for this submission without applying or approving them. Verify all landmarks and independent checks." +
    (hasWarning ? " The AI draft may be based on an earlier submission." : "") +
    (revisionSha256 && /^[a-f0-9]{64}$/i.test(revisionSha256)
      ? ` AI revision SHA-256: ${revisionSha256}.`
      : "")
  );
}

/** Record an explicit human approval without obscuring the source of AI points. */
export function reviewSnapshotGuidance(
  target: ReviewTarget,
  usingPreview: boolean,
  hasWarning: boolean,
  revisionSha256?: string
): string | undefined {
  if (target !== "approved")
    return aiDraftSubmissionGuidance(usingPreview, hasWarning, revisionSha256);
  return (
    "The reviewer explicitly requested approval of this displayed research review snapshot." +
    (usingPreview
      ? " Its points originated in the displayed AI draft and were not applied to the separate working points."
      : "") +
    (usingPreview && hasWarning ? " The AI draft may be based on an earlier submission." : "") +
    (usingPreview && revisionSha256 && /^[a-f0-9]{64}$/i.test(revisionSha256)
      ? ` AI revision SHA-256: ${revisionSha256}.`
      : "") +
    " This does not establish a zoning determination."
  );
}

export function issueReviewFeedback(
  result: GitHubReviewResult,
  issue: number,
  checksum: boolean,
  target: ReviewTarget = "changes-requested"
) {
  if (result.status === "submitted") {
    if (target === "approved")
      return {
        kind: "success" as const,
        message: `Review snapshot saved and Issue #${issue} marked approved. The Issue remains open; no processing was started.`
      };
    return {
      kind: "success" as const,
      message: checksum
        ? `Review submitted to Issue #${issue}. The submitted snapshot was saved and marked changes requested. Share the authorized map image separately.`
        : `Review submitted to Issue #${issue}. The submitted snapshot was saved and marked changes requested, but the image checksum was unavailable. Verify the image separately before applying revisions.`
    };
  }
  if (result.status === "body-unconfirmed")
    return {
      kind: "warning" as const,
      message:
        target === "approved"
          ? "Approval was not confirmed and the review file may or may not have been saved. Download the review submission JSON, then check the repository file and Issue label before retrying or reloading."
          : "The review may or may not have been saved. Download the review submission JSON to preserve your work, then check the repository file and Issue label before retrying or reloading."
    };
  if (result.status === "saved-label-incomplete")
    return {
      kind: "warning" as const,
      message:
        target === "approved"
          ? "Approval was not confirmed. An approved label may have been applied but may not match the current file. Inspect the Issue and saved review before relying on it or retrying."
          : "Review data was saved, but the label update may be incomplete. Check the Issue before trying again."
    };
  return {
    kind: "error" as const,
    message:
      result.status === "invalid-review"
        ? result.message
        : "The review was not submitted. Check your token, Issue access, map ID, and whether the Issue changed."
  };
}

/** Notify only when GitHub confirms the file and Issue update. */
export function issueReviewCompletionFeedback(
  result: GitHubReviewResult,
  issue: number,
  checksum: boolean,
  target: ReviewTarget,
  earlierSnapshot: boolean,
  notify: (message: string) => void
) {
  const feedback = issueReviewFeedback(result, issue, checksum, target);
  if (result.status !== "submitted") return feedback;
  const displayed = earlierSnapshot
    ? {
        kind: "warning" as const,
        message:
          feedback.message +
          " This used an earlier snapshot. Changes to the displayed map or review made since submission are not included."
      }
    : feedback;
  notify(displayed.message);
  return displayed;
}

async function reviewImageSha(url: string): Promise<string | undefined> {
  try {
    if (!window.crypto?.subtle) throw new Error("SHA-256 unavailable");
    const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error("Review image unavailable");
    const limit = 50 * 1024 * 1024;
    const reportedSize = Number(response.headers.get("content-length"));
    if (Number.isFinite(reportedSize) && reportedSize > limit)
      throw new Error("Review image too large");
    if (!response.body) throw new Error("Review image stream unavailable");
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const result = await reader.read();
        if (result.done) break;
        total += result.value.byteLength;
        if (total > limit) {
          await reader.cancel();
          throw new Error("Review image too large");
        }
        chunks.push(result.value);
      }
    } finally {
      reader.releaseLock();
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const digest = await window.crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(
      ""
    );
  } catch {
    return undefined;
  }
}

interface PointDataDownloadProps {
  project: GeoreferenceProject;
  controlPoints: GroundControlPoint[];
  analysis: GeoreferenceAnalysis;
  draftTransformation?: PiecewiseWarp;
  draftTransformationImageSha256?: string;
  hasPendingPoint?: boolean;
  hasPendingSuggestion?: boolean;
  isMovePending?: boolean;
  disabled?: boolean;
  /** Block GitHub writes while the saved transformation is unverified. */
  remoteSubmitBlocked?: boolean;
  issueNumber?: number;
  localReviewActive?: boolean;
  usingAiDraftPreview?: boolean;
  aiDraftWarning?: string;
  aiDraftRevisionSha256?: string;
  aiDraftPreviewLoading?: boolean;
  reviewImageUrl?: string;
  onApprovalInProgressChange?: (busy: boolean) => void;
  suggestionPins: SuggestionPin[];
  roadCandidateCaptures?: RoadCandidateCapture[];
}

export function PointDataDownload({
  project,
  controlPoints,
  analysis,
  draftTransformation,
  draftTransformationImageSha256,
  hasPendingPoint = false,
  hasPendingSuggestion = false,
  isMovePending = false,
  disabled = false,
  remoteSubmitBlocked = false,
  issueNumber,
  localReviewActive = false,
  usingAiDraftPreview = false,
  aiDraftWarning,
  aiDraftRevisionSha256,
  aiDraftPreviewLoading = false,
  reviewImageUrl,
  onApprovalInProgressChange,
  suggestionPins,
  roadCandidateCaptures = []
}: PointDataDownloadProps) {
  const [message, setMessage] = useState("");
  const [submissionMessage, setSubmissionMessage] = useState("");
  const [issueRequestMessage, setIssueRequestMessage] = useState("");
  const [submissionIssue, setSubmissionIssue] = useState(issueNumber ? String(issueNumber) : "");
  const [round, setRound] = useState("1");
  const [requestAiControlPoints, setRequestAiControlPoints] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [postingTarget, setPostingTarget] = useState<ReviewTarget>();
  const posting = postingTarget !== undefined;
  const [postMessage, setPostMessage] = useState("");
  const [postKind, setPostKind] = useState<FeedbackKind>("neutral");
  const [submissionBaseline, setSubmissionBaseline] = useState<
    | { state: "loading" }
    | { state: "ready"; sha: string | null; mapId: string; issue: string }
    | { state: "error"; message: string }
  >({ state: "loading" });
  const [tokenInput, setTokenInput] = useState("");
  const [tokenSaved, setTokenSaved] = useState(() => {
    if (typeof window === "undefined") return false;
    try {
      return Boolean(readReviewToken(window.localStorage));
    } catch {
      return false;
    }
  });
  const postingRef = useRef(false);
  const imageSourceUrl = reviewImageUrl ?? project.historicMap.rawImageUrl;
  const aiDraftGuidance = aiDraftSubmissionGuidance(
    usingAiDraftPreview,
    Boolean(aiDraftWarning),
    aiDraftRevisionSha256
  );
  const currentContextRef = useRef({
    mapId: project.id,
    issueNumber,
    controlPoints,
    draftTransformation,
    draftTransformationImageSha256,
    suggestionPins,
    requestAiControlPoints,
    imageSourceUrl,
    usingAiDraftPreview,
    aiDraftWarning,
    aiDraftRevisionSha256,
    disabled,
    remoteSubmitBlocked,
    hasPendingPoint,
    isMovePending,
    hasPendingSuggestion
  });
  currentContextRef.current = {
    mapId: project.id,
    issueNumber,
    controlPoints,
    draftTransformation,
    draftTransformationImageSha256,
    suggestionPins,
    requestAiControlPoints,
    imageSourceUrl,
    usingAiDraftPreview,
    aiDraftWarning,
    aiDraftRevisionSha256,
    disabled,
    remoteSubmitBlocked,
    hasPendingPoint,
    isMovePending,
    hasPendingSuggestion
  };
  const repository = import.meta.env.VITE_GITHUB_REPOSITORY;
  const issueFieldId = useId();
  const roundFieldId = useId();
  const tokenFieldId = useId();

  useEffect(() => {
    setSubmissionIssue(issueNumber ? String(issueNumber) : "");
    setRequestAiControlPoints(false);
  }, [issueNumber, project.id]);

  useEffect(() => {
    setPostMessage("");
    setPostKind("neutral");
  }, [project.id, issueNumber, controlPoints, suggestionPins]);

  useEffect(() => {
    try {
      return watchPersistentReviewToken(window.localStorage, window, setTokenSaved);
    } catch {
      setTokenSaved(false);
    }
  }, []);

  // Capture the version observed when the reviewer opens this map. Never use a
  // newly fetched SHA at submit time to overwrite somebody else's newer work.
  useEffect(() => {
    let cancelled = false;
    const issue = submissionIssue.trim();
    setSubmissionBaseline({ state: "loading" });
    if (!repository || !/^[1-9]\d*$/.test(issue) || !Number.isSafeInteger(Number(issue))) {
      return () => {
        cancelled = true;
      };
    }
    let token: string | undefined;
    try {
      token = readReviewToken(window.localStorage);
    } catch {
      // Public repositories may be read without a token.
    }
    void readReviewSubmissionFile({
      repository,
      mapId: project.id,
      issueNumber: Number(issue),
      token
    }).then(
      (file) => {
        if (!cancelled)
          setSubmissionBaseline({
            state: "ready",
            sha: file?.sha ?? null,
            mapId: project.id,
            issue
          });
      },
      (error: unknown) => {
        if (!cancelled)
          setSubmissionBaseline({
            state: "error",
            message: error instanceof Error ? error.message : "Could not check saved review data."
          });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [repository, project.id, submissionIssue, tokenSaved]);

  function downloadPointData() {
    if (disabled || controlPoints.length === 0 || isMovePending || hasPendingSuggestion) return;
    let objectUrl: string | undefined;
    try {
      const data = buildPointDataExport(
        project,
        controlPoints,
        analysis,
        undefined,
        suggestionPins,
        draftTransformation
      );
      if (aiDraftGuidance) data.note += " " + aiDraftGuidance;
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
      const sha256 = await reviewImageSha(imageSourceUrl);
      if (draftTransformation && (!sha256 || sha256 !== draftTransformationImageSha256))
        throw new Error(WARP_IMAGE_MISMATCH);
      const data = buildReviewSubmission({
        project,
        points: controlPoints,
        analysis,
        draftTransformation,
        issueNumber: issueInput ? Number(issueInput) : undefined,
        round: Number(round),
        requestAiControlPoints,
        reviewerGuidance: aiDraftGuidance,
        suggestionPins,
        roadCandidateCaptures,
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
          [
            REVIEW_SUBMISSION_SIZE_ERROR,
            SUGGESTION_REDACTION_LENGTH_ERROR,
            WARP_IMAGE_MISMATCH
          ].includes(error.message)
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
        requestAiControlPoints,
        suggestionPins
      });
      if (aiDraftGuidance) request += "\n\n" + aiDraftGuidance;
    } catch (error) {
      setIssueRequestMessage(
        error instanceof Error ? error.message : "Could not prepare the request."
      );
      return;
    }
    try {
      await navigator.clipboard.writeText(request);
      setIssueRequestMessage(
        "Copied. Review the text before sharing it. A copied request does not mark the Issue for review."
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
          "Clipboard unavailable. Review the downloaded request before sharing it. This does not mark the Issue for review."
        );
      } catch {
        URL.revokeObjectURL(url);
        setIssueRequestMessage("Could not copy or download the review request.");
      }
    }
  }

  function storeToken() {
    if (postingRef.current) return;
    setPostKind("neutral");
    try {
      savePersistentReviewToken(window.localStorage, tokenInput, () => window.sessionStorage);
      setTokenInput("");
      setTokenSaved(true);
      setPostMessage("Token saved in this browser. Use Forget token to remove it.");
    } catch {
      setPostKind("error");
      setPostMessage("Could not save the token. Check its format and browser storage permissions.");
    }
  }

  function forgetToken() {
    if (postingRef.current) return;
    setPostKind("neutral");
    try {
      forgetPersistentReviewToken(window.localStorage, () => window.sessionStorage);
      setTokenInput("");
      setTokenSaved(false);
      setPostMessage("Saved token removed from this browser.");
    } catch {
      setPostKind("error");
      setPostMessage("Could not remove the token. Clear this site's browser storage to remove it.");
    }
  }

  async function markIssueForReview(targetStatus: ReviewTarget) {
    if (
      !repository ||
      disabled ||
      remoteSubmitBlocked ||
      controlPoints.length === 0 ||
      hasPendingPoint ||
      isMovePending ||
      hasPendingSuggestion ||
      preparing ||
      postingRef.current ||
      !tokenSaved ||
      submissionBaseline.state !== "ready" ||
      submissionBaseline.mapId !== project.id ||
      submissionBaseline.issue !== submissionIssue.trim()
    )
      return;
    setPostKind("error");
    const issueInput = submissionIssue.trim();
    if (!/^[1-9]\d*$/.test(issueInput) || !Number.isSafeInteger(Number(issueInput))) {
      setPostMessage("Enter the Issue number before submitting the review.");
      return;
    }
    if (!/^[1-9]\d*$/.test(round) || Number(round) > 9999) {
      setPostMessage("Enter a whole review round from 1 to 9999.");
      return;
    }
    let token: string | undefined;
    try {
      token = readReviewToken(window.localStorage);
      if (!token) {
        setTokenSaved(false);
        setPostMessage("Enter and save your GitHub token before submitting the review.");
        return;
      }
    } catch {
      setPostMessage("The saved token could not be read from browser storage.");
      return;
    }
    const confirmed =
      targetStatus === "approved"
        ? confirmReviewApproval(
            project.id,
            Number(issueInput),
            usingAiDraftPreview,
            Boolean(aiDraftWarning),
            requestAiControlPoints,
            (message) => window.confirm(message)
          )
        : confirmAiDraftSubmission(usingAiDraftPreview, Boolean(aiDraftWarning), (message) =>
            window.confirm(message)
          );
    if (!confirmed) {
      setPostKind("neutral");
      setPostMessage(
        targetStatus === "approved"
          ? "Approval cancelled. Nothing was sent."
          : "Submission cancelled. Nothing was sent."
      );
      return;
    }
    postingRef.current = true;
    setPostingTarget(targetStatus);
    if (targetStatus === "approved") onApprovalInProgressChange?.(true);
    setPostKind("neutral");
    setPostMessage("Preparing the review and updating the Issue…");
    try {
      const sha256 = await reviewImageSha(imageSourceUrl);
      if (
        currentContextRef.current.mapId !== project.id ||
        currentContextRef.current.issueNumber !== issueNumber ||
        currentContextRef.current.controlPoints !== controlPoints ||
        currentContextRef.current.draftTransformation !== draftTransformation ||
        currentContextRef.current.draftTransformationImageSha256 !==
          draftTransformationImageSha256 ||
        currentContextRef.current.suggestionPins !== suggestionPins ||
        currentContextRef.current.requestAiControlPoints !== requestAiControlPoints ||
        currentContextRef.current.imageSourceUrl !== imageSourceUrl ||
        currentContextRef.current.usingAiDraftPreview !== usingAiDraftPreview ||
        currentContextRef.current.aiDraftWarning !== aiDraftWarning ||
        currentContextRef.current.aiDraftRevisionSha256 !== aiDraftRevisionSha256 ||
        currentContextRef.current.disabled ||
        currentContextRef.current.remoteSubmitBlocked ||
        currentContextRef.current.hasPendingPoint ||
        currentContextRef.current.isMovePending ||
        currentContextRef.current.hasPendingSuggestion
      ) {
        setPostKind("warning");
        setPostMessage("The displayed map or review changed. Check it and submit again.");
        return;
      }
      if (targetStatus === "approved" && !sha256) {
        setPostKind("error");
        setPostMessage(
          "Approval was not recorded because the review image could not be checksummed. Check image access and try again."
        );
        return;
      }
      if (draftTransformation && (!sha256 || sha256 !== draftTransformationImageSha256))
        throw new Error(WARP_IMAGE_MISMATCH);
      const submission = buildReviewSubmission({
        project,
        points: controlPoints,
        analysis,
        draftTransformation,
        issueNumber: Number(issueInput),
        round: Number(round),
        requestAiControlPoints: targetStatus === "approved" ? false : requestAiControlPoints,
        reviewerGuidance: reviewSnapshotGuidance(
          targetStatus,
          usingAiDraftPreview,
          Boolean(aiDraftWarning),
          aiDraftRevisionSha256
        ),
        suggestionPins,
        roadCandidateCaptures,
        image: { kind: localReviewActive ? "local-review-copy" : "repository-review-copy", sha256 }
      });
      const result = await markGitHubReview({
        repository,
        mapId: project.id,
        issueNumber: Number(issueInput),
        submission,
        token,
        expectedSubmissionSha: submissionBaseline.sha,
        targetStatus
      });
      if (
        currentContextRef.current.mapId !== project.id ||
        currentContextRef.current.issueNumber !== issueNumber
      )
        return;
      if (result.status === "submitted" || result.status === "saved-label-incomplete") {
        setSubmissionBaseline({
          state: "ready",
          sha: result.savedSubmissionSha,
          mapId: project.id,
          issue: issueInput
        });
      }
      const earlierSnapshot =
        currentContextRef.current.controlPoints !== controlPoints ||
        currentContextRef.current.draftTransformation !== draftTransformation ||
        currentContextRef.current.draftTransformationImageSha256 !==
          draftTransformationImageSha256 ||
        currentContextRef.current.suggestionPins !== suggestionPins ||
        currentContextRef.current.requestAiControlPoints !== requestAiControlPoints ||
        currentContextRef.current.imageSourceUrl !== imageSourceUrl ||
        currentContextRef.current.usingAiDraftPreview !== usingAiDraftPreview ||
        currentContextRef.current.aiDraftWarning !== aiDraftWarning ||
        currentContextRef.current.aiDraftRevisionSha256 !== aiDraftRevisionSha256 ||
        currentContextRef.current.disabled ||
        currentContextRef.current.remoteSubmitBlocked ||
        currentContextRef.current.hasPendingPoint ||
        currentContextRef.current.isMovePending ||
        currentContextRef.current.hasPendingSuggestion;
      const feedback = issueReviewCompletionFeedback(
        result,
        Number(issueInput),
        Boolean(sha256),
        targetStatus,
        earlierSnapshot,
        (message) => window.alert(message)
      );
      setPostKind(feedback.kind);
      setPostMessage(feedback.message);
    } catch (error) {
      if (
        currentContextRef.current.mapId !== project.id ||
        currentContextRef.current.issueNumber !== issueNumber
      )
        return;
      setPostKind("error");
      setPostMessage(error instanceof Error ? error.message : "The review could not be prepared.");
    } finally {
      postingRef.current = false;
      setPostingTarget(undefined);
      if (targetStatus === "approved") onApprovalInProgressChange?.(false);
    }
  }

  const approvalDisabledReason = !repository
    ? "Approving requires a configured GitHub repository."
    : !tokenSaved
      ? "Save a GitHub token in this browser before approving."
      : submissionBaseline.state === "error"
        ? "Resolve the saved-review error above before approving."
        : submissionBaseline.state !== "ready" ||
            submissionBaseline.mapId !== project.id ||
            submissionBaseline.issue !== submissionIssue.trim()
          ? "Enter the Issue number and wait for the saved review to load before approving."
          : remoteSubmitBlocked
            ? "Verify the saved review or choose to continue with the current view before approving."
            : disabled
              ? aiDraftPreviewLoading
                ? "Wait for the AI draft preview before approving."
                : "Open a map successfully before approving."
              : controlPoints.length === 0
                ? "Add or load point pairs before approving."
                : hasPendingPoint || isMovePending || hasPendingSuggestion
                  ? "Finish or cancel the current point or suggestion edit before approving."
                  : preparing || posting
                    ? "Wait for the current action to finish before approving."
                    : undefined;

  return (
    <section className="panel point-data-download" aria-label="Download point data">
      <h2>Share point data</h2>
      {usingAiDraftPreview ? (
        <p className="panel-note" role="status">
          Downloads and submissions use the displayed AI draft points. Your separate working points
          remain unchanged. AI-generated points require explicit human review.
        </p>
      ) : null}
      <p className="panel-note">
        Download a draft JSON containing completed point pairs, roles and quality results. It does
        not include the map image; share that separately. Review the file before sharing because
        coordinates, labels and notes may be sensitive. Download stays in this browser.
      </p>
      {hasPendingPoint ? (
        <p className="panel-note">
          The unfinished point pair is not included in downloads. Finish or cancel it before marking
          the Issue for review.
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
        <p className="panel-note">
          {aiDraftPreviewLoading
            ? "Wait for the AI draft preview to finish loading before submitting."
            : "Open a map successfully before downloading point data."}
        </p>
      ) : null}
      {remoteSubmitBlocked ? (
        <p className="panel-note" role="status">
          GitHub updates are unavailable until the saved review is verified or you choose to
          continue with the current view. Local downloads remain available.
        </p>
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
        Nearby modern-road candidates captured for {Math.min(roadCandidateCaptures.length, 20)} of{" "}
        {controlPoints.length} points. To collect candidates, zoom in on the modern map and center
        each point until the map finishes loading. Up to 20 points include candidate details; other
        points are marked unavailable. These are partial, unverified references, not confirmed
        landmarks. The point coordinates and candidate road names are shared with the Issue's
        audience when you submit.
      </p>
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
        disabled={preparing || posting}
        inputMode="numeric"
        onChange={(event) => {
          setSubmissionIssue(event.target.value);
          setPostMessage("");
          setPostKind("neutral");
        }}
        type="text"
        value={submissionIssue}
      />
      <label className="field-label" htmlFor={roundFieldId}>
        Review round
      </label>
      <input
        id={roundFieldId}
        disabled={preparing || posting}
        inputMode="numeric"
        onChange={(event) => {
          setRound(event.target.value);
          setPostMessage("");
          setPostKind("neutral");
        }}
        type="text"
        value={round}
      />
      <label className="field-label">
        <input
          type="checkbox"
          checked={requestAiControlPoints}
          disabled={preparing || posting}
          onChange={(event) => {
            setRequestAiControlPoints(event.target.checked);
            setPostMessage("");
            setPostKind("neutral");
          }}
        />{" "}
        Ask AI to suggest its own landmark pairs
      </label>
      <p className="panel-note">
        The AI can propose new fit and independent check points for you to inspect. Your current
        points stay in the review, and any proposed changes require your review and explicit
        application. A Codex operator must still initiate the AI review.
      </p>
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
      <h3>Submit the map review</h3>
      <p className="panel-note">
        Enter your own GitHub personal access token with Issues and Contents read and write access
        to this repository. Saving keeps the token in this browser's local storage across tabs and
        browser restarts until you use Forget token or clear site data. Scripts on this browser
        origin and browser extensions may be able to read it; use a restricted token and a trusted
        browser. Never put the token in comments, URLs, or map files.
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
        Save the point pairs and suggestion pins in a repository file and mark the Issue changes
        requested so a Codex operator can find it. This does not upload the map image or close the
        Issue. The file and its history are visible to anyone with repository access; in a public
        repository they are public even if later deleted. Check the coordinates and notes before
        submitting, and do not include secrets. Share an authorized map image separately. Codex does
        not start automatically.
      </p>
      {submissionBaseline.state === "error" ? (
        <p className="panel-note review-submit-feedback is-error" role="status">
          {submissionBaseline.message}
        </p>
      ) : null}
      {submissionBaseline.state === "ready" && submissionBaseline.sha ? (
        <p className="panel-note">
          A submitted review already exists, but its points are not automatically restored here.
          Submitting replaces its current file with this browser's points and suggestions; Git
          history retains earlier versions. Check the latest AI draft and coordinate with other
          reviewers before submitting. Conflicts are detected only for updates after this Page
          loads.
        </p>
      ) : null}
      {!repository ? (
        <p className="panel-note">
          Submitting a review requires a configured GitHub repository. You can still copy the
          request below.
        </p>
      ) : null}
      <button
        className="primary-button"
        disabled={
          !repository ||
          !tokenSaved ||
          submissionBaseline.state !== "ready" ||
          disabled ||
          remoteSubmitBlocked ||
          controlPoints.length === 0 ||
          hasPendingPoint ||
          isMovePending ||
          hasPendingSuggestion ||
          preparing ||
          posting
        }
        onClick={() => void markIssueForReview("changes-requested")}
        type="button"
      >
        {postingTarget === "changes-requested" ? "Submitting review…" : "Submit review to Issue"}
      </button>
      <h3 data-approve-heading tabIndex={-1}>
        Done / Approve
      </h3>
      <p className="panel-note">
        When you have reviewed the displayed points and suggestions, save this snapshot and mark the
        Issue approved. The Issue stays open; this does not start processing or establish a zoning
        determination. Approval requires an accessible review image for its checksum. The checksum
        identifies fetched bytes; if the source changed, they may differ from what you saw. Later
        file edits can make the approval label stale.
      </p>
      <button
        className="primary-button"
        data-approve-action
        disabled={Boolean(approvalDisabledReason)}
        onClick={() => void markIssueForReview("approved")}
        type="button"
      >
        {postingTarget === "approved" ? "Approving…" : "Done / Approve"}
      </button>
      {approvalDisabledReason ? (
        <p className="panel-note" role="status">
          {approvalDisabledReason}
        </p>
      ) : null}
      {postMessage ? (
        <p className={`panel-note review-submit-feedback is-${postKind}`} role="status">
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
