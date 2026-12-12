import { useState, type FormEvent } from "react";
import { isValidMapId, localMapIdFromFileName, resolveLocalMapId } from "../lib/mapIntake";

interface PrivateReviewLauncherProps {
  onOpenIntake: (input: { mapId: string; issueNumber?: number }) => void;
  onOpenLocalReview: (input: { file: File; issueNumber?: number; mapId?: string }) => void;
}

export function PrivateReviewLauncher({
  onOpenIntake,
  onOpenLocalReview
}: PrivateReviewLauncherProps) {
  const [mapId, setMapId] = useState("");
  const [localMapId, setLocalMapId] = useState("");
  const [issueNumber, setIssueNumber] = useState("");
  const [selectedFile, setSelectedFile] = useState<File>();
  const [formError, setFormError] = useState<string>();

  function parsedIssueNumber(): number | undefined {
    const parsed = Number(issueNumber);
    return /^[1-9][0-9]*$/.test(issueNumber) && Number.isSafeInteger(parsed) ? parsed : undefined;
  }

  function handleRepositorySubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!isValidMapId(mapId)) {
      setFormError(
        "Enter the map ID from the Issue using lowercase letters, numbers, and hyphens."
      );
      return;
    }
    if (issueNumber && !parsedIssueNumber()) {
      setFormError("Issue number must be a positive whole number.");
      return;
    }
    setFormError(undefined);
    onOpenIntake({ mapId, issueNumber: parsedIssueNumber() });
  }

  function handleLocalSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedFile) {
      setFormError("Choose a PNG, JPEG, or WebP review image first.");
      return;
    }
    if (issueNumber && !parsedIssueNumber()) {
      setFormError("Issue number must be a positive whole number.");
      return;
    }
    let resolvedMapId: string;
    try {
      resolvedMapId = resolveLocalMapId(selectedFile.name, localMapId);
    } catch {
      setFormError(
        "Enter the map ID from the Issue using lowercase letters, numbers, and hyphens."
      );
      return;
    }
    setFormError(undefined);
    onOpenLocalReview({
      file: selectedFile,
      issueNumber: parsedIssueNumber(),
      mapId: resolvedMapId
    });
  }

  return (
    <section className="private-review-launcher panel" aria-label="Open a map review">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">Review workspace</p>
          <h2>Open the map linked to your Issue</h2>
        </div>
        <span className="source-badge">Browser workspace</span>
      </div>
      <p className="panel-note">
        You can optionally use a GitHub token to mark an Issue for review. No Issue is changed until
        you explicitly submit a review.
      </p>

      <div className="private-review-options">
        <form className="private-review-form" onSubmit={handleRepositorySubmit}>
          <h3>Repository review copy</h3>
          <p>
            Use the map ID from the Issue. The picker loads the small review copy from
            <code> maps/inbox</code>. Opening the copy does not require a token.
          </p>
          <label className="field-label" htmlFor="map-id">
            Map ID
          </label>
          <input
            id="map-id"
            onChange={(event) => setMapId(event.target.value)}
            placeholder="kentwood-mi-zoning-1970"
            value={mapId}
          />
          <label className="field-label" htmlFor="repository-issue-number">
            Issue number (optional)
          </label>
          <input
            id="repository-issue-number"
            inputMode="numeric"
            min="1"
            onChange={(event) => setIssueNumber(event.target.value)}
            placeholder="42"
            type="number"
            value={issueNumber}
          />
          <button className="primary-button" type="submit">
            Open repository copy
          </button>
        </form>

        <form className="private-review-form" onSubmit={handleLocalSubmit}>
          <h3>Private Issue attachment or local review copy</h3>
          <p>
            Download an authorized image from the Issue or Dropbox, then select it here. It stays in
            this browser session and is not uploaded or committed.
          </p>
          <label className="field-label" htmlFor="local-review-image">
            Review image
          </label>
          <input
            accept="image/png,image/jpeg,image/webp"
            id="local-review-image"
            onChange={(event) => setSelectedFile(event.target.files?.[0])}
            type="file"
          />
          <label className="field-label" htmlFor="local-map-id">
            Map ID from the Issue (optional)
          </label>
          <input
            id="local-map-id"
            onChange={(event) => setLocalMapId(event.target.value)}
            placeholder="kentwood-mi-zoning-1970"
            value={localMapId}
          />
          <p className="panel-note">
            Use the Issue's exact map identifier when marking it for review. Leave blank to use an
            ID derived from the file name.
          </p>
          <label className="field-label" htmlFor="local-issue-number">
            Issue number (optional)
          </label>
          <input
            id="local-issue-number"
            inputMode="numeric"
            min="1"
            onChange={(event) => setIssueNumber(event.target.value)}
            placeholder="42"
            type="number"
            value={issueNumber}
          />
          <p className="file-name">
            {selectedFile
              ? "Will open as " + (localMapId.trim() || localMapIdFromFileName(selectedFile.name))
              : "Use a PNG, JPEG, or WebP review image. Convert PDF pages before loading."}
          </p>
          <button className="primary-button" type="submit">
            Open local review copy
          </button>
        </form>
      </div>

      {formError ? (
        <p className="form-error" role="alert">
          {formError}
        </p>
      ) : null}
    </section>
  );
}
