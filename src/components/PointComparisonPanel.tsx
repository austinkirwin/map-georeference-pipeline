import type { GroundControlPoint } from "../domain/types";
import type { ResidualVectorResult } from "../lib/residualVectors";

interface PointComparisonPanelProps {
  controlPoints: GroundControlPoint[];
  result: ResidualVectorResult;
  hasTransform: boolean;
  selectedId?: string;
  onSelect: (id: string) => void;
  onMove: (id: string, side: "historic" | "modern") => void;
}

export function PointComparisonPanel({
  controlPoints,
  result,
  hasTransform,
  selectedId,
  onSelect,
  onMove
}: PointComparisonPanelProps) {
  const vectorById = new Map(result.vectors.map((vector) => [vector.id, vector]));
  return (
    <section className="panel comparison-panel" aria-label="Point comparison">
      <p className="eyebrow">Point comparison</p>
      <h2>Fit and check residuals</h2>
      <p className="panel-note">
        Hollow circle: predicted historic position. Solid circle: selected modern position. The line
        joins them at true map scale; zoom in to see small differences.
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
                  <span>{point.label}</span>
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
