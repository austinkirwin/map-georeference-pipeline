import { useState } from "react";
import type { GeoreferenceProject, GroundControlPoint } from "../domain/types";
import {
  previewManualRevision,
  revisionContextMatches,
  type ManualRevisionContext
} from "../lib/manualRevisionImport";
import { readRevisionImage } from "../lib/revisionImage";
import type { RevisionFinding } from "../lib/reviewRevision";
import { readReviewToken } from "../lib/githubReview";
import { loadIssueRevision } from "../lib/issueRevisionLoader";
import { issueReviewMatches, type LoadedIssueReview } from "../lib/issueRevisionBinding";

const MAX_JSON_BYTES = 1024 * 1024;

export interface ManualRevisionApply extends ManualRevisionContext {
  candidatePoints: GroundControlPoint[];
  findings: RevisionFinding[];
  image: Blob;
}

interface Props {
  project: GeoreferenceProject;
  issueNumber?: number;
  points: GroundControlPoint[];
  disabled: boolean;
  onApply: (value: ManualRevisionApply) => boolean;
}

type Preview = ReturnType<typeof previewManualRevision> & ManualRevisionApply;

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
export function ManualRevisionImport({ project, issueNumber, points, disabled, onApply }: Props) {
  const [source, setSource] = useState<File>();
  const [revision, setRevision] = useState<File>();
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [freshSession, setFreshSession] = useState(false);
  const [loadedFromIssue, setLoadedFromIssue] = useState<LoadedIssueReview>();
  const repository = import.meta.env.VITE_GITHUB_REPOSITORY;
  const snapshot = JSON.stringify(points);
  const context: ManualRevisionContext = {
    projectId: project.id,
    imageUrl: project.historicMap.rawImageUrl,
    widthPx: project.historicMap.widthPx,
    heightPx: project.historicMap.heightPx,
    issueNumber,
    pointSnapshot: snapshot
  };
  const stale = !!preview && !revisionContextMatches(preview, context);
  const loadedContextMatches = issueReviewMatches(loadedFromIssue, {
    mapId: project.id,
    issueNumber,
    imageUrl: project.historicMap.rawImageUrl
  });

  async function loadFromIssue() {
    if (!repository || !issueNumber || disabled || busy) return;
    let token: string | undefined;
    try {
      token = readReviewToken(window.localStorage);
    } catch {
      setMessage("Browser token storage is unavailable.");
      return;
    }
    if (!token) {
      setMessage(
        "Save your GitHub token in Share point data before loading a review from an Issue."
      );
      return;
    }
    const requested = { mapId: project.id, issueNumber, imageUrl: project.historicMap.rawImageUrl };
    setPreview(undefined);
    setSource(undefined);
    setRevision(undefined);
    setLoadedFromIssue(undefined);
    setBusy(true);
    setMessage("Loading the follow-up and source review data from GitHub…");
    try {
      const files = await loadIssueRevision({
        repository,
        mapId: requested.mapId,
        issueNumber: requested.issueNumber,
        token
      });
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
      setLoadedFromIssue({ ...requested, sourceIssueNumber: files.sourceIssueNumber });
      setMessage(
        "Review files loaded. Verify the source Issue, then preview the draft. For an empty point set, select the fresh-review option first."
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The Issue review could not be loaded.");
    } finally {
      setBusy(false);
    }
  }

  async function inspect() {
    if (!source || !revision || disabled || busy) return;
    if (!loadedContextMatches) {
      setMessage("The map or Issue changed. Load the review from the current Issue again.");
      return;
    }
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
      const candidate = previewManualRevision({
        source: sourceFile.data,
        sourceFileSha256: await digest(sourceFile.bytes),
        imageSha256: image.sha256,
        revision: revisionFile.data,
        project,
        issueNumber: loadedFromIssue?.sourceIssueNumber ?? issueNumber,
        currentPoints: points,
        freshSession
      });
      setPreview({ ...candidate, ...context, image: image.image });
      setMessage(
        "Draft preview ready. The checksum matches bytes fetched now, which may differ from the image previously displayed. Check the proposed changes and QA; after applying, inspect the pinned image and alignment again."
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The revision could not be verified.");
    } finally {
      setBusy(false);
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
    setMessage("Draft points applied for review. They are not approved.");
  }

  return (
    <details className="panel manual-revision-import">
      <summary>Preview a proposed point revision</summary>
      <p className="panel-note">
        Select the exact review submission JSON and proposed revision JSON. The image must match.
        Normally the source Issue and current points must match too. Applying changes keeps
        fit/check roles; a human must verify them. Any AI findings appear on the overlay for this
        page session after applying the draft.
      </p>
      <button
        type="button"
        className="text-button"
        disabled={!repository || !issueNumber || disabled || busy}
        onClick={() => void loadFromIssue()}
      >
        Load review from this Issue
      </button>
      <p className="panel-note">
        Uses your saved GitHub token to read this follow-up Issue and its source Issue. Check that
        the Issues are related; the data remains an unapproved draft. If either Issue lacks its
        matching review data, select the original and revision JSON files below instead.
      </p>
      {loadedFromIssue ? (
        <p className="panel-note">
          Source Issue #{loadedFromIssue.sourceIssueNumber}; current Issue #{issueNumber}. Their
          relationship must be verified by a human.
        </p>
      ) : null}
      <label className="field-label">
        <input
          type="checkbox"
          checked={freshSession}
          disabled={busy}
          onChange={(event) => {
            setFreshSession(event.currentTarget.checked);
            setPreview(undefined);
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
          disabled={busy}
          onChange={(event) => {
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
          disabled={busy}
          onChange={(event) => {
            setRevision(event.currentTarget.files?.[0]);
            setLoadedFromIssue(undefined);
            setPreview(undefined);
          }}
        />
      </label>
      <button
        type="button"
        className="text-button"
        disabled={!source || !revision || disabled || busy}
        onClick={() => void inspect()}
      >
        {busy ? "Checking…" : "Preview revision"}
      </button>
      {message ? (
        <p className="panel-note" role="status">
          {message}
        </p>
      ) : null}
      {preview ? (
        <div>
          {freshSession ? (
            <p>
              Source Issue #{preview.sourceIssueNumber}; current Issue #{issueNumber}. Their
              relationship has not been verified. Check both Issues before applying this draft.
            </p>
          ) : null}
          <p>
            {preview.changedCount} changed point pairs; {preview.omittedPointIds.length} omitted
            points stay unchanged. {preview.findings.length} AI findings will be available in the
            overlay.
          </p>
          <p className="panel-note">
            Fit RMSE: {preview.analysis.fitRmseMeters?.toFixed(1) ?? "not fitted"} m · Independent
            check RMSE: {preview.analysis.checkRmseMeters?.toFixed(1) ?? "not available"} m · Sheet
            coverage: {Math.round(preview.analysis.coverageRatio * 100)}%. Residuals are Web
            Mercator projected metres, not ground distances.
          </p>
          {preview.analysis.warnings.map((warning, index) => (
            <p key={index} className="panel-note">
              {warning}
            </p>
          ))}
          {preview.note ? <p>Agent note: {preview.note}</p> : null}
          <ul>
            {preview.candidatePoints.map((point, index) => {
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
          {preview.omittedPointIds.length ? (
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
            Apply proposed points as draft
          </button>
        </div>
      ) : null}
    </details>
  );
}
