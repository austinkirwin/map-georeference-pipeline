import { useState } from "react";
import type { GeoreferenceProject, GroundControlPoint } from "../domain/types";
import type { GeoreferenceAnalysis } from "../lib/georeference";
import { buildPointDataExport } from "../lib/pointDataExport";

interface PointDataDownloadProps {
  project: GeoreferenceProject;
  controlPoints: GroundControlPoint[];
  analysis: GeoreferenceAnalysis;
  hasPendingPoint?: boolean;
  isMovePending?: boolean;
  disabled?: boolean;
}

export function PointDataDownload({
  project,
  controlPoints,
  analysis,
  hasPendingPoint = false,
  isMovePending = false,
  disabled = false
}: PointDataDownloadProps) {
  const [message, setMessage] = useState("");

  function downloadPointData() {
    if (disabled || controlPoints.length === 0 || isMovePending) return;
    let objectUrl: string | undefined;
    try {
      const data = buildPointDataExport(project, controlPoints, analysis);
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
    } catch {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      setMessage("The point data could not be downloaded. Please try again.");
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
      {disabled ? (
        <p className="panel-note">Open a map successfully before downloading point data.</p>
      ) : null}
      <button
        className="text-button"
        disabled={disabled || controlPoints.length === 0 || isMovePending}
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
    </section>
  );
}
