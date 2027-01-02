import { useEffect, useRef, useState } from "react";
import type { GeoreferenceProject, GroundControlPoint } from "../domain/types";
import {
  previewManualRevision,
  revisionContextMatches,
  type ManualRevisionContext
} from "../lib/manualRevisionImport";
import { readRevisionImage } from "../lib/revisionImage";
import type { RevisionFinding } from "../lib/reviewRevision";
import type { PiecewiseWarp } from "../lib/piecewiseWarp";
import type { GeoreferenceAnalysis } from "../lib/georeference";
import { piecewiseQaAnalysis } from "../lib/warpViewState";
import type { ReviewerFinding } from "../lib/reviewerFindings";
import { withReviewedPoints, type DisplayFinding } from "../lib/displayFinding";
import { readReviewToken } from "../lib/githubReview";
import { loadIssueRevision } from "../lib/issueRevisionLoader";
import { issueReviewMatches, type LoadedIssueReview } from "../lib/issueRevisionBinding";

const MAX_JSON_BYTES = 1024 * 1024;
const STALE_DRAFT_WARNING =
  "These findings are from an earlier submission; the current Issue submission has changed or could not be verified. Request a new AI review before treating them as current.";

export interface ManualRevisionApply extends ManualRevisionContext {
  revisionSha256: string;
  candidatePoints: GroundControlPoint[];
  draftTransformation?: PiecewiseWarp;
  draftTransformationImageSha256?: string;
  findings: RevisionFinding[];
  reviewerFindings: ReviewerFinding[];
  reviewerWarning?: string;
  draftWarning?: string;
  image: Blob;
}

/** A verified AI draft for a temporary overlay, never an applied point set. */
export type ManualRevisionCandidate = ReturnType<typeof previewManualRevision> &
  ManualRevisionApply & {
    /** False means the proposed overlay is view-only until the working points match its source. */
    applicableToCurrentPoints: boolean;
  };

interface Props {
  project: GeoreferenceProject;
  issueNumber?: number;
  points: GroundControlPoint[];
  disabled: boolean;
  onApply: (value: ManualRevisionApply) => boolean;
  onPreviewCandidate?: (value: ManualRevisionCandidate | undefined) => void;
  onClearFindings?: (context: ManualRevisionContext) => void;
  onMatchingFindings?: (value: ManualRevisionApply) => void;
  onDraftFindings?: (
    value: ManualRevisionContext & {
      revisionSha256: string;
      findings: RevisionFinding[];
      reviewerFindings: ReviewerFinding[];
      reviewerWarning?: string;
      draftWarning?: string;
    }
  ) => void;
}

type Preview = ManualRevisionCandidate;

/** The displayed numbers must describe the transform under review. */
export function previewQualityAnalysis(preview: {
  analysis: GeoreferenceAnalysis;
  candidatePoints: GroundControlPoint[];
  draftTransformation?: PiecewiseWarp;
}) {
  return preview.draftTransformation
    ? piecewiseQaAnalysis(preview.analysis, preview.draftTransformation, preview.candidatePoints)
    : preview.analysis;
}

/** Pin point findings to the validated draft, never an unrelated current point. */
export function findingsAtDraftPositions(
  findings: RevisionFinding[],
  draftPoints: GroundControlPoint[]
): DisplayFinding[] {
  return withReviewedPoints(findings, draftPoints).map((finding) => {
    if (finding.target.kind !== "point") return finding;
    const pointId = finding.target.pointId;
    const point = draftPoints.find((item) => item.id === pointId);
    if (!point) throw new Error("The reviewed point is unavailable.");
    return {
      ...finding,
      text: "Reviewed draft position; current point may differ. " + finding.text,
      target: { kind: "pixel", historicPixel: { ...point.historicPixel } }
    };
  });
}

/** Only attach findings to the displayed points when the checked draft is unchanged. */
export function canDisplayMatchingFindings(
  preview: ManualRevisionContext & { changedCount: number; draftTransformation?: PiecewiseWarp },
  current: ManualRevisionContext,
  freshSession: boolean,
  disabled: boolean
): boolean {
  return (
    !freshSession &&
    !disabled &&
    preview.changedCount === 0 &&
    !preview.draftTransformation &&
    revisionContextMatches(preview, current)
  );
}

/** Only expose a candidate overlay for the unchanged, idle review context. */
export function canDisplayCandidatePreview(
  candidate: ManualRevisionContext,
  current: ManualRevisionContext,
  disabled: boolean
): boolean {
  return !disabled && revisionContextMatches(candidate, current);
}

async function digest(bytes: ArrayBuffer): Promise<string> {
  if (!window.crypto?.subtle) throw new Error("This browser cannot verify SHA-256 checksums.");
  const hash = await window.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function readJsonFile(file: File): Promise<{ data: unknown; bytes: ArrayBuffer }> {
  if (file.size < 1 || file.size > MAX_JSON_BYTES)
    throw new Error("Each JSON file must be at most 1 MiB.");
  const bytes = await file.arrayBuffer();
  try {
    return { data: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)), bytes };
  } catch {
    throw new Error("A selected file is not valid UTF-8 JSON.");
  }
}

/** Local import only: nothing is uploaded, approved or submitted. */
export function ManualRevisionImport({
  project,
  issueNumber,
  points,
  disabled,
  onApply,
  onPreviewCandidate,
  onClearFindings,
  onMatchingFindings,
  onDraftFindings
}: Props) {
  const [source, setSource] = useState<File>();
  const [revision, setRevision] = useState<File>();
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [freshSession, setFreshSession] = useState(false);
  const [loadedFromIssue, setLoadedFromIssue] = useState<
    LoadedIssueReview & { draftNumber?: number; currentSubmissionMatches?: boolean }
  >();
  const [autoLoading, setAutoLoading] = useState(false);
  const repository = import.meta.env.VITE_GITHUB_REPOSITORY;
  const snapshot = JSON.stringify(points);
  const current = useRef({ project, issueNumber, points, disabled, snapshot });
  current.current = { project, issueNumber, points, disabled, snapshot };
  const onMatchingFindingsRef = useRef(onMatchingFindings);
  onMatchingFindingsRef.current = onMatchingFindings;
  const onDraftFindingsRef = useRef(onDraftFindings);
  onDraftFindingsRef.current = onDraftFindings;
  const onPreviewCandidateRef = useRef(onPreviewCandidate);
  onPreviewCandidateRef.current = onPreviewCandidate;
  const manualFiles = useRef(false);
  const autoAttempted = useRef(new Set<string>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      onPreviewCandidateRef.current?.(undefined);
    };
  }, []);
  const context: ManualRevisionContext = {
    projectId: project.id,
    imageUrl: project.historicMap.rawImageUrl,
    widthPx: project.historicMap.widthPx,
    heightPx: project.historicMap.heightPx,
    issueNumber,
    pointSnapshot: snapshot
  };
  const stale = !!preview && !revisionContextMatches(preview, context);
  useEffect(() => {
    if (stale) onPreviewCandidateRef.current?.(undefined);
  }, [stale]);
  const loadedContextMatches = issueReviewMatches(loadedFromIssue, {
    mapId: project.id,
    issueNumber,
    imageUrl: project.historicMap.rawImageUrl
  });

  useEffect(() => {
    if (!repository || !issueNumber || disabled || manualFiles.current) return;
    const selectedRepository = repository;
    const key = JSON.stringify([
      repository,
      project.id,
      issueNumber,
      project.historicMap.rawImageUrl
    ]);
    if (autoAttempted.current.has(key)) return;
    let cancelled = false;
    const requested = current.current;
    const requestedIssue = issueNumber;
    setAutoLoading(true);
    async function loadAndPreview() {
      let token: string | undefined;
      try {
        token = readReviewToken(window.localStorage);
      } catch {
        // Public Issues can be read without browser token storage.
      }
      let files: Awaited<ReturnType<typeof loadIssueRevision>>;
      try {
        files = await loadIssueRevision({
          repository: selectedRepository,
          mapId: requested.project.id,
          issueNumber: requestedIssue,
          token
        });
      } catch (error) {
        // Ordinary intake Issues do not have a revision bundle.
        if (
          !cancelled &&
          error instanceof Error &&
          error.message !== "The Issue's review data is missing or ambiguous."
        )
          setMessage(
            "Could not automatically load a review. Use Load review from this Issue to retry; private Issues require a saved GitHub token."
          );
        if (!cancelled) autoAttempted.current.add(key);
        return;
      }
      if (cancelled || manualFiles.current) return;
      const matchesRequest = () => {
        const latest = current.current;
        return (
          !cancelled &&
          !manualFiles.current &&
          !latest.disabled &&
          latest.issueNumber === requestedIssue &&
          latest.project.id === requested.project.id &&
          latest.project.historicMap.rawImageUrl === requested.project.historicMap.rawImageUrl &&
          latest.project.historicMap.widthPx === requested.project.historicMap.widthPx &&
          latest.project.historicMap.heightPx === requested.project.historicMap.heightPx &&
          latest.snapshot === requested.snapshot
        );
      };
      if (!matchesRequest()) {
        if (!cancelled && !manualFiles.current)
          setMessage("The review changed while loading. Use Load review from this Issue to retry.");
        return;
      }
      const sourceFile = new File(
        [Uint8Array.from(files.sourceBytes).buffer],
        "source-review.json",
        {
          type: "application/json"
        }
      );
      const revisionFile = new File(
        [Uint8Array.from(files.revisionBytes).buffer],
        "ai-revision.json",
        {
          type: "application/json"
        }
      );
      setSource(sourceFile);
      setRevision(revisionFile);
      setLoadedFromIssue({
        mapId: requested.project.id,
        issueNumber: requestedIssue,
        imageUrl: requested.project.historicMap.rawImageUrl,
        sourceIssueNumber: files.sourceIssueNumber,
        reviewIssueNumber: files.reviewIssueNumber,
        draftNumber: files.draftNumber,
        currentSubmissionMatches: files.currentSubmissionMatches
      });
      try {
        const [sourceData, revisionData, image] = await Promise.all([
          readJsonFile(sourceFile),
          readJsonFile(revisionFile),
          readRevisionImage(requested.project.historicMap.rawImageUrl, window.location.href, {
            width: requested.project.historicMap.widthPx,
            height: requested.project.historicMap.heightPx
          })
        ]);
        const fresh = requested.points.length === 0;
        const [sourceFileSha256, revisionSha256] = await Promise.all([
          digest(sourceData.bytes),
          digest(revisionData.bytes)
        ]);
        const common = {
          source: sourceData.data,
          sourceFileSha256,
          imageSha256: image.sha256,
          revision: revisionData.data,
          project: requested.project,
          issueNumber: files.sourceIssueNumber
        };
        // Independently validate and reconstruct the reviewed draft before
        // attempting to match it against the user's current working points.
        const draft = previewManualRevision({ ...common, currentPoints: [], freshSession: true });
        let candidate: ReturnType<typeof previewManualRevision> | undefined;
        if (fresh) candidate = draft;
        else {
          try {
            candidate = previewManualRevision({ ...common, currentPoints: requested.points });
          } catch {
            // A changed working set must never be overwritten by this import.
          }
        }
        if (!matchesRequest()) {
          if (!cancelled && !manualFiles.current)
            setMessage(
              "Points changed while loading the review. Preview it again before applying."
            );
          return;
        }
        const checkedContext = {
          projectId: requested.project.id,
          imageUrl: requested.project.historicMap.rawImageUrl,
          widthPx: requested.project.historicMap.widthPx,
          heightPx: requested.project.historicMap.heightPx,
          issueNumber: requestedIssue,
          pointSnapshot: requested.snapshot
        };
        if (candidate) {
          setFreshSession(fresh);
          const result = {
            ...candidate,
            applicableToCurrentPoints: true,
            revisionSha256,
            findings: withReviewedPoints(
              candidate.findings,
              draft.pointSetReplacesSource ? draft.candidatePoints : draft.baselinePoints
            ),
            ...checkedContext,
            draftWarning:
              files.currentSubmissionMatches === false ? STALE_DRAFT_WARNING : undefined,
            image: image.image
          };
          setPreview(result);
          if (canDisplayCandidatePreview(result, checkedContext, current.current.disabled))
            onPreviewCandidateRef.current?.(result);
          if (canDisplayMatchingFindings(result, result, fresh, current.current.disabled)) {
            onMatchingFindingsRef.current?.(result);
            setMessage(
              "A matching draft review was loaded. Its findings are available in the workspace; verify the source Issue and each finding."
            );
            return;
          }
        }
        if (!candidate) {
          const viewOnly: ManualRevisionCandidate = {
            ...draft,
            applicableToCurrentPoints: false,
            revisionSha256,
            findings: withReviewedPoints(
              draft.findings,
              draft.pointSetReplacesSource ? draft.candidatePoints : draft.baselinePoints
            ),
            ...checkedContext,
            draftWarning:
              files.currentSubmissionMatches === false ? STALE_DRAFT_WARNING : undefined,
            image: image.image
          };
          if (canDisplayCandidatePreview(viewOnly, checkedContext, current.current.disabled))
            onPreviewCandidateRef.current?.(viewOnly);
        }
        onDraftFindingsRef.current?.({
          ...checkedContext,
          revisionSha256,
          findings: findingsAtDraftPositions(draft.findings, draft.candidatePoints),
          reviewerFindings: draft.reviewerFindings,
          reviewerWarning: draft.reviewerWarning,
          draftWarning: files.currentSubmissionMatches === false ? STALE_DRAFT_WARNING : undefined
        });
        setMessage(
          fresh
            ? "The AI draft is ready to preview. Inspect its proposed points and explicitly apply them if appropriate."
            : candidate
              ? "The AI draft is ready to preview. Your points have not changed; verify the source Issue before applying proposed points."
              : "The AI draft is available for viewing. Your current points differ from the reviewed submission and were not changed; resolve the mismatch before applying."
        );
      } catch {
        if (matchesRequest())
          setMessage(
            "Review files were found, but could not be previewed automatically. Check the source, image and current points, then preview manually."
          );
      }
    }
    void loadAndPreview().finally(() => {
      if (!cancelled) {
        autoAttempted.current.add(key);
        setAutoLoading(false);
      }
    });
    return () => {
      cancelled = true;
      setAutoLoading(false);
    };
  }, [
    repository,
    issueNumber,
    project.id,
    project.historicMap.rawImageUrl,
    project.historicMap.widthPx,
    project.historicMap.heightPx,
    disabled
  ]);

  async function loadFromIssue() {
    if (!repository || !issueNumber || disabled || busy || autoLoading) return;
    manualFiles.current = true;
    onPreviewCandidateRef.current?.(undefined);
    onClearFindings?.(context);
    let token: string | undefined;
    try {
      token = readReviewToken(window.localStorage);
    } catch {
      // Public Issues can still be read without a saved token.
    }
    const requested = { mapId: project.id, issueNumber, imageUrl: project.historicMap.rawImageUrl };
    setPreview(undefined);
    setSource(undefined);
    setRevision(undefined);
    setLoadedFromIssue(undefined);
    setBusy(true);
    setMessage("Loading the review and source data from GitHub…");
    try {
      const files = await loadIssueRevision({
        repository,
        mapId: requested.mapId,
        issueNumber: requested.issueNumber,
        token
      });
      if (
        !mounted.current ||
        current.current.issueNumber !== requested.issueNumber ||
        current.current.project.id !== requested.mapId ||
        current.current.project.historicMap.rawImageUrl !== requested.imageUrl
      )
        return;
      setSource(
        new File([Uint8Array.from(files.sourceBytes).buffer], "source-review.json", {
          type: "application/json"
        })
      );
      setRevision(
        new File([Uint8Array.from(files.revisionBytes).buffer], "ai-revision.json", {
          type: "application/json"
        })
      );
      setLoadedFromIssue({
        ...requested,
        sourceIssueNumber: files.sourceIssueNumber,
        reviewIssueNumber: files.reviewIssueNumber,
        draftNumber: files.draftNumber,
        currentSubmissionMatches: files.currentSubmissionMatches
      });
      setMessage(
        "Review files loaded. Verify the source Issue, then preview the draft. For an empty point set, select the fresh-review option first."
      );
    } catch (error) {
      if (mounted.current)
        setMessage(
          error instanceof Error ? error.message : "The Issue review could not be loaded."
        );
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function inspect() {
    if (!source || !revision || disabled || busy || autoLoading) return;
    if (!loadedContextMatches) {
      setMessage("The map or Issue changed. Load the review from the current Issue again.");
      return;
    }
    onClearFindings?.(context);
    onPreviewCandidateRef.current?.(undefined);
    setPreview(undefined);
    setBusy(true);
    setMessage("Checking the submitted draft, revision and review image…");
    try {
      const [sourceFile, revisionFile, image] = await Promise.all([
        readJsonFile(source),
        readJsonFile(revision),
        readRevisionImage(context.imageUrl, window.location.href, {
          width: context.widthPx,
          height: context.heightPx
        })
      ]);
      const [sourceFileSha256, revisionSha256] = await Promise.all([
        digest(sourceFile.bytes),
        digest(revisionFile.bytes)
      ]);
      const sourceIssue = loadedFromIssue?.sourceIssueNumber ?? issueNumber;
      if (
        !freshSession &&
        !loadedFromIssue &&
        (!sourceFile.data ||
          typeof sourceFile.data !== "object" ||
          !("issueNumber" in sourceFile.data) ||
          sourceFile.data.issueNumber !== sourceIssue)
      )
        throw new Error("The submitted draft does not match this Issue.");
      const common = {
        source: sourceFile.data,
        sourceFileSha256,
        imageSha256: image.sha256,
        revision: revisionFile.data,
        project,
        issueNumber: sourceIssue
      };
      const draft = previewManualRevision({ ...common, currentPoints: [], freshSession: true });
      let candidate: ReturnType<typeof previewManualRevision> | undefined;
      try {
        candidate = previewManualRevision({ ...common, currentPoints: points, freshSession });
      } catch {
        // The checked draft may be shown without replacing mismatched points.
      }
      if (!mounted.current) return;
      const latest = current.current;
      const currentContext = {
        projectId: latest.project.id,
        imageUrl: latest.project.historicMap.rawImageUrl,
        widthPx: latest.project.historicMap.widthPx,
        heightPx: latest.project.historicMap.heightPx,
        issueNumber: latest.issueNumber,
        pointSnapshot: latest.snapshot
      };
      if (latest.disabled || !revisionContextMatches(context, currentContext)) {
        setMessage("The map or points changed while checking the review. Preview again.");
        return;
      }
      const result = candidate
        ? {
            ...candidate,
            applicableToCurrentPoints: true,
            revisionSha256,
            findings: withReviewedPoints(
              candidate.findings,
              draft.pointSetReplacesSource ? draft.candidatePoints : draft.baselinePoints
            ),
            ...context,
            draftWarning:
              loadedFromIssue?.currentSubmissionMatches === false ? STALE_DRAFT_WARNING : undefined,
            image: image.image
          }
        : undefined;
      if (result) {
        setPreview(result);
        if (canDisplayCandidatePreview(result, currentContext, latest.disabled))
          onPreviewCandidateRef.current?.(result);
      } else {
        const viewOnly: ManualRevisionCandidate = {
          ...draft,
          applicableToCurrentPoints: false,
          revisionSha256,
          findings: withReviewedPoints(
            draft.findings,
            draft.pointSetReplacesSource ? draft.candidatePoints : draft.baselinePoints
          ),
          ...context,
          draftWarning:
            loadedFromIssue?.currentSubmissionMatches === false ? STALE_DRAFT_WARNING : undefined,
          image: image.image
        };
        if (canDisplayCandidatePreview(viewOnly, currentContext, latest.disabled))
          onPreviewCandidateRef.current?.(viewOnly);
      }
      const matching = Boolean(
        result && canDisplayMatchingFindings(result, currentContext, freshSession, latest.disabled)
      );
      if (matching && result) {
        onMatchingFindingsRef.current?.(result);
      } else {
        onDraftFindingsRef.current?.({
          ...context,
          revisionSha256,
          findings: findingsAtDraftPositions(draft.findings, draft.candidatePoints),
          reviewerFindings: draft.reviewerFindings,
          reviewerWarning: draft.reviewerWarning,
          draftWarning:
            loadedFromIssue?.currentSubmissionMatches === false ? STALE_DRAFT_WARNING : undefined
        });
      }
      setMessage(
        points.length === 0
          ? candidate
            ? "The AI draft is ready to preview. Inspect its proposed points and explicitly apply them if appropriate."
            : "Review findings are loaded at draft positions. Select the fresh review option and preview again to inspect and apply its points."
          : matching
            ? "Matching review findings are loaded. Verify the source Issue and each finding."
            : candidate
              ? "Review findings are loaded at draft positions. Your points have not changed; verify the source and alignment."
              : "The AI draft is available for viewing. Your current points differ from the reviewed submission and were not changed; resolve the mismatch before applying."
      );
    } catch (error) {
      if (mounted.current)
        setMessage(error instanceof Error ? error.message : "The revision could not be verified.");
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  function apply() {
    if (!preview || stale || disabled || busy) return;
    try {
      if (!onApply(preview)) {
        setMessage("The review changed. Recheck the source and preview before applying.");
        return;
      }
    } catch {
      setMessage("The draft could not be applied. No changes were made.");
      return;
    }
    setPreview(undefined);
    onPreviewCandidateRef.current?.(undefined);
    setMessage("Draft points applied for review. They are not approved.");
  }

  const previewQuality = preview ? previewQualityAnalysis(preview) : undefined;

  return (
    <details
      className="panel manual-revision-import"
      open={Boolean(preview || message) || undefined}
    >
      <summary>Preview a proposed point revision</summary>
      <p className="panel-note">
        Select the exact review submission JSON and proposed revision JSON. The image must match.
        Normally the source Issue and current points must match too. Applying point edits keeps
        fit/check roles; a human must verify them. Findings for a changed or mismatched draft use
        its reviewed positions; applying point changes always requires your explicit action.
      </p>
      <button
        type="button"
        className="text-button"
        disabled={!repository || !issueNumber || disabled || busy || autoLoading}
        onClick={() => void loadFromIssue()}
      >
        Load review from this Issue
      </button>
      <p className="panel-note">
        Reads the draft and its source data from GitHub, using your saved token if present. The
        review may be on this Issue or a separate linked Issue; verify its source and landmarks. If
        the matching review data is unavailable, select the original and revision JSON files below
        instead.
      </p>
      {loadedFromIssue && loadedContextMatches ? (
        loadedFromIssue.sourceIssueNumber === loadedFromIssue.reviewIssueNumber ? (
          <p className="panel-note">
            {loadedFromIssue.draftNumber !== undefined
              ? `AI draft ${loadedFromIssue.draftNumber}`
              : "AI draft"}{" "}
            on Issue #{loadedFromIssue.sourceIssueNumber}; verify its source and landmarks.
          </p>
        ) : (
          <p className="panel-note">
            Source Issue #{loadedFromIssue.sourceIssueNumber}; review Issue #
            {loadedFromIssue.reviewIssueNumber ?? issueNumber}; current Issue #{issueNumber}. Their
            relationship must be verified by a human.
          </p>
        )
      ) : null}
      {loadedFromIssue &&
      loadedContextMatches &&
      loadedFromIssue.currentSubmissionMatches === false ? (
        <p className="panel-note" role="status">
          {STALE_DRAFT_WARNING}
        </p>
      ) : null}
      <label className="field-label">
        <input
          type="checkbox"
          checked={freshSession}
          disabled={busy || autoLoading}
          onChange={(event) => {
            setFreshSession(event.currentTarget.checked);
            setPreview(undefined);
            onPreviewCandidateRef.current?.(undefined);
            setMessage("");
          }}
        />{" "}
        Start a fresh review from these files (requires no current points)
      </label>
      {freshSession ? (
        <p className="panel-note">
          This reconstructs source points from the submission. The source and current Issues may
          differ; you must verify their relationship in GitHub. A checksum does not verify who
          created the files or whether the landmarks are correct.
        </p>
      ) : null}
      <label className="field-label">
        Original review submission JSON
        <input
          type="file"
          accept="application/json,.json"
          disabled={busy || autoLoading}
          onChange={(event) => {
            manualFiles.current = true;
            onClearFindings?.(context);
            onPreviewCandidateRef.current?.(undefined);
            setSource(event.currentTarget.files?.[0]);
            setLoadedFromIssue(undefined);
            setPreview(undefined);
          }}
        />
      </label>
      <label className="field-label">
        Proposed revision JSON
        <input
          type="file"
          accept="application/json,.json"
          disabled={busy || autoLoading}
          onChange={(event) => {
            manualFiles.current = true;
            onClearFindings?.(context);
            onPreviewCandidateRef.current?.(undefined);
            setRevision(event.currentTarget.files?.[0]);
            setLoadedFromIssue(undefined);
            setPreview(undefined);
          }}
        />
      </label>
      <button
        type="button"
        className="text-button"
        disabled={!source || !revision || disabled || busy || autoLoading}
        onClick={() => void inspect()}
      >
        {busy ? "Checking…" : "Preview revision"}
      </button>
      {message ? (
        <p className="panel-note" role="status">
          {message}
        </p>
      ) : null}
      {preview && previewQuality ? (
        <div>
          {freshSession && preview.sourceOrigin !== "codex-initial-context" ? (
            <p>
              Source Issue #{preview.sourceIssueNumber}; current Issue #{issueNumber}. Their
              relationship has not been verified. Check both Issues before applying this draft.
            </p>
          ) : null}
          <p>
            {preview.sourceOrigin === "codex-initial-context"
              ? `Initial AI draft: ${preview.proposedPointCount} proposed point pairs. No human points were submitted; applying adds these as an unapproved working draft.`
              : preview.pointSetReplacesSource
                ? `The AI proposes ${preview.proposedPointCount} new point pairs. Applying this draft replaces the current working points; the submitted originals remain in the Issue.`
                : `${preview.changedCount} changed point pairs; ${preview.omittedPointIds.length} omitted points stay unchanged.`}{" "}
            {preview.findings.length} AI findings are available in the workspace.
          </p>
          <p className="panel-note">
            Method:{" "}
            {preview.draftTransformation
              ? "Piecewise warp (draft)"
              : previewQuality.transform
                ? "Affine"
                : "Not fitted"}{" "}
            · Fit RMSE: {previewQuality.fitRmseMeters?.toFixed(1) ?? "not fitted"} m · Independent
            check RMSE: {previewQuality.checkRmseMeters?.toFixed(1) ?? "not available"} m · Sheet
            coverage: {Math.round(previewQuality.coverageRatio * 100)}%. Residuals are Web Mercator
            projected metres, not ground distances.
          </p>
          {previewQuality.warnings.map((warning, index) => (
            <p key={index} className="panel-note">
              {warning}
            </p>
          ))}
          {preview.note ? <p>Agent note: {preview.note}</p> : null}
          <ul>
            {preview.candidatePoints.map((point, index) => {
              if (preview.pointSetReplacesSource) {
                return (
                  <li key={point.id}>
                    {point.label} ({point.role}): pixel ({point.historicPixel.x},{" "}
                    {point.historicPixel.y}); longitude/latitude ({point.modernLocation.longitude},{" "}
                    {point.modernLocation.latitude})
                  </li>
                );
              }
              const before = preview.baselinePoints[index];
              if (
                !before ||
                (point.historicPixel.x === before.historicPixel.x &&
                  point.historicPixel.y === before.historicPixel.y &&
                  point.modernLocation.longitude === before.modernLocation.longitude &&
                  point.modernLocation.latitude === before.modernLocation.latitude)
              )
                return null;
              return (
                <li key={point.id}>
                  {point.label} ({point.role}): pixel ({before.historicPixel.x},{" "}
                  {before.historicPixel.y}) → ({point.historicPixel.x}, {point.historicPixel.y});
                  longitude/latitude ({before.modernLocation.longitude},{" "}
                  {before.modernLocation.latitude}) → ({point.modernLocation.longitude},{" "}
                  {point.modernLocation.latitude})
                </li>
              );
            })}
          </ul>
          {!preview.pointSetReplacesSource && preview.omittedPointIds.length ? (
            <p className="panel-note">Omitted IDs: {preview.omittedPointIds.join(", ")}</p>
          ) : null}
          {preview.notes.map((note) => (
            <p key={note.id} className="panel-note">
              {note.id}: {note.text}
            </p>
          ))}
          {stale ? (
            <p role="status">
              The current map, Issue or points changed. Preview again before applying.
            </p>
          ) : null}
          <button
            type="button"
            className="primary-button"
            disabled={disabled || stale || busy}
            onClick={apply}
          >
            {preview.pointSetReplacesSource
              ? "Replace working points with AI draft"
              : "Apply proposed points as draft"}
          </button>
        </div>
      ) : null}
    </details>
  );
}
