import type { GroundControlPoint } from "../domain/types";
import { controlPointNumbers } from "../lib/controlPointNumbers";
import type { ResidualVectorResult } from "../lib/residualVectors";

interface PointComparisonPanelProps {
  controlPoints: GroundControlPoint[];
  result: ResidualVectorResult;
  hasTransform: boolean;
  selectedId?: string;
  dragSide: "historic" | "modern";
  dragDisabledReason?: string;
  onSelect: (id: string) => void;
  onMove: (id: string, side: "historic" | "modern") => void;
  onDragSideChange: (side: "historic" | "modern") => void;
}

export function PointComparisonPanel({
  controlPoints,
  result,
  hasTransform,
  selectedId,
  dragSide,
  dragDisabledReason,
  onSelect,
  onMove,
  onDragSideChange
}: PointComparisonPanelProps) {
  const vectorById = new Map(result.vectors.map((vector) => [vector.id, vector]));
  const numbers = controlPointNumbers(controlPoints);
  return (
    <section className="panel comparison-panel" aria-label="Point comparison">
      <p className="eyebrow">Point comparison</p>
      <h2>Fit and check residuals</h2>
      <div className="comparison-legend" aria-label="Point symbols">
        <span>
          <i className="comparison-legend-ring" aria-hidden="true" /> Hollow: predicted historic
          position
        </span>
        <span>
          <i className="comparison-legend-solid" aria-hidden="true" /> Solid: selected modern
          position
        </span>
        <span>
          <i className="comparison-legend-line" aria-hidden="true" /> Line: difference at map scale
        </span>
        <span>Green: fit · Orange: independent check</span>
      </div>
      <fieldset className="comparison-drag-options">
        <legend>When symbols overlap, prefer</legend>
        <label>
          <input
            type="radio"
            name="comparison-drag-side"
            checked={dragSide === "modern"}
            onChange={() => onDragSideChange("modern")}
          />
          Modern (solid)
        </label>
        <label>
          <input
            type="radio"
            name="comparison-drag-side"
            checked={dragSide === "historic"}
            onChange={() => onDragSideChange("historic")}
          />
          Historic (hollow)
        </label>
      </fieldset>
      <p className="panel-note">
        Drag a hollow historic ring or a solid modern point directly. If both are equally close to
        your click, this setting chooses which one moves. If different pairs overlap, select the
        intended pair below first. The Move buttons offer a non-drag alternative.
      </p>
      {dragDisabledReason ? (
        <p className="comparison-empty" role="status">
          {dragDisabledReason}
        </p>
      ) : null}
      <p className="panel-note">
        Dragging a historic fit point changes its source-image pixel and refits the map, so its
        predicted location may move again after release. Check the feature on the original scan.
      </p>
      <p className="panel-note">
        Residuals are Web Mercator projected metres, not ground distances. A large residual is a
        reason to review the pair; it does not identify which click is wrong. Three fit points can
        have near-zero fit error without proving accuracy; use separate independent checks.
      </p>
      {!hasTransform ? (
        <p className="comparison-empty">
          Add at least three non-collinear fit points to compare locations.
        </p>
      ) : null}
      {result.invalidPointIds.length > 0 ? (
        <p className="comparison-empty" role="alert">
          {result.invalidPointIds.length} enabled point(s) could not be shown because their
          coordinates are outside the supported map range or invalid.
        </p>
      ) : null}
      {controlPoints.length === 0 ? (
        <p className="comparison-empty">No point pairs have been placed yet.</p>
      ) : (
        <div className="comparison-list" role="list" aria-label="Point residuals">
          {controlPoints.map((point) => {
            const vector = vectorById.get(point.id);
            const description = !point.enabled
              ? "Excluded"
              : !hasTransform
                ? "Not fitted"
                : !vector
                  ? "Unavailable"
                  : vector.residualProjectedMeters.toFixed(
                      vector.residualProjectedMeters < 10 ? 1 : 0
                    ) + " projected m";
            return (
              <div className="comparison-row" role="listitem" key={point.id}>
                <button
                  type="button"
                  className="comparison-point-button"
                  disabled={!vector}
                  aria-pressed={selectedId === point.id}
                  onClick={() => onSelect(point.id)}
                >
                  <span>
                    {point.role === "fit" ? "Fit" : "Check"} {numbers.get(point.id)} · {point.label}
                  </span>
                  <span>
                    {point.role === "fit" ? "Fit" : "Independent check"} · {description}
                  </span>
                </button>
                {vector && selectedId === point.id ? (
                  <div>
                    <p className="panel-note">
                      Selected modern minus predicted historic: east{" "}
                      {vector.dxProjectedMeters.toFixed(1)} m, north{" "}
                      {vector.dyProjectedMeters.toFixed(1)} m (projected).
                    </p>
                    <div
                      className="control-point-move-actions"
                      role="group"
                      aria-label={"Move " + point.label}
                    >
                      <button
                        className="control-point-move-button"
                        onClick={() => onMove(point.id, "historic")}
                        type="button"
                      >
                        Move historic
                      </button>
                      <button
                        className="control-point-move-button"
                        onClick={() => onMove(point.id, "modern")}
                        type="button"
                      >
                        Move modern
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
