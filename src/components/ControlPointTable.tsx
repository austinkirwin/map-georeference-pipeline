import type { GroundControlPoint } from "../domain/types";
import { controlPointNumbers } from "../lib/controlPointNumbers";

export type ControlPointMoveSide = "historic" | "modern";

interface ControlPointTableProps {
  controlPoints: GroundControlPoint[];
  residualMetersByPointId: Record<string, number>;
  onToggle: (id: string) => void;
  movingPoint?: { id: string; side: ControlPointMoveSide };
  onMovePoint: (id: string, side: ControlPointMoveSide) => void;
  onCancelMove: () => void;
}

export function ControlPointTable({
  controlPoints,
  residualMetersByPointId,
  onToggle,
  movingPoint,
  onMovePoint,
  onCancelMove
}: ControlPointTableProps) {
  const movingLandmark = controlPoints.find((point) => point.id === movingPoint?.id);
  const pointNumbers = controlPointNumbers(controlPoints);
  return (
    <section className="panel control-points-panel">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">Control points</p>
          <h2>Fit and check points</h2>
        </div>
        <span>{controlPoints.filter((point) => point.enabled).length} active</span>
      </div>
      {movingPoint && movingLandmark ? (
        <div className="control-point-move-notice" role="status">
          <span>
            Moving {movingLandmark.label}: click its new {movingPoint.side} location on the map.
          </span>
          <button className="control-point-move-button" onClick={onCancelMove} type="button">
            Cancel move
          </button>
        </div>
      ) : null}
      <div
        aria-label="Control points table; scroll to see more"
        className="table-scroll"
        role="region"
        tabIndex={0}
      >
        <table>
          <thead>
            <tr>
              <th scope="col">Use</th>
              <th scope="col">Landmark</th>
              <th scope="col">Role</th>
              <th scope="col">Residual</th>
            </tr>
          </thead>
          <tbody>
            {controlPoints.map((point) => (
              <tr className={movingPoint?.id === point.id ? "is-moving" : undefined} key={point.id}>
                <td>
                  <input
                    aria-label={"Use " + point.label}
                    checked={point.enabled}
                    onChange={() => onToggle(point.id)}
                    type="checkbox"
                  />
                </td>
                <td>
                  <strong>{point.label}</strong>
                  <small>{point.kind.replaceAll("_", " ")}</small>
                  <div
                    className="control-point-move-actions"
                    role="group"
                    aria-label={"Move " + point.label}
                  >
                    <button
                      aria-label={"Move historic location of " + point.label}
                      aria-pressed={movingPoint?.id === point.id && movingPoint.side === "historic"}
                      className="control-point-move-button"
                      onClick={() => onMovePoint(point.id, "historic")}
                      type="button"
                    >
                      Move historic
                    </button>
                    <button
                      aria-label={"Move modern location of " + point.label}
                      aria-pressed={movingPoint?.id === point.id && movingPoint.side === "modern"}
                      className="control-point-move-button"
                      onClick={() => onMovePoint(point.id, "modern")}
                      type="button"
                    >
                      Move modern
                    </button>
                  </div>
                </td>
                <td>
                  <span className={"role-pill " + point.role}>
                    {point.role} {pointNumbers.get(point.id)}
                  </span>
                </td>
                <td>{formatMeters(residualMetersByPointId[point.id])}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="panel-note">
        Fit points calculate the transform. Independent check points stay out of it; their residual
        tests accuracy on landmarks the transform did not use. Residuals are Web Mercator projected
        metres, not ground-distance measurements.
      </p>
    </section>
  );
}

function formatMeters(value: number | undefined): string {
  return value === undefined ? "—" : value.toFixed(value < 10 ? 1 : 0) + " m";
}
