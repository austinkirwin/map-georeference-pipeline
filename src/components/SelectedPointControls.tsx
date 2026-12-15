import type { GroundControlPoint } from "../domain/types";
import { controlPointNumbers } from "../lib/controlPointNumbers";

interface SelectedPointControlsProps {
  points: GroundControlPoint[];
  selectedId?: string;
  movingPoint?: { id: string; side: "historic" | "modern" };
  disabled?: boolean;
  onToggle: (id: string) => void;
  onMove: (id: string, side: "historic" | "modern") => void;
  onCancelMove: () => void;
}

/** Compact controls keep excluded points and non-drag editing accessible. */
export function SelectedPointControls({
  points,
  selectedId,
  movingPoint,
  disabled = false,
  onToggle,
  onMove,
  onCancelMove
}: SelectedPointControlsProps) {
  const selected = points.find((point) => point.id === selectedId);
  const numbers = controlPointNumbers(points);
  if (!selected) return null;
  return (
    <section className="selected-point-controls" aria-label="Selected landmark">
      <strong>
        {selected.role === "fit" ? "Fit" : "Check"} {numbers.get(selected.id)} · {selected.label}
        {selected.enabled ? "" : " (excluded)"}
      </strong>
      <div className="selected-point-actions">
        <label>
          <input
            type="checkbox"
            checked={selected.enabled}
            disabled={disabled || Boolean(movingPoint)}
            onChange={() => onToggle(selected.id)}
          />{" "}
          {selected.role === "fit" ? "Include in fit" : "Include independent check"}
        </label>
        <button
          type="button"
          className="text-button"
          disabled={disabled}
          onClick={() => onMove(selected.id, "historic")}
        >
          Move historic by click
        </button>
        <button
          type="button"
          className="text-button"
          disabled={disabled}
          onClick={() => onMove(selected.id, "modern")}
        >
          Move modern by click
        </button>
        {movingPoint ? (
          <button type="button" className="text-button" onClick={onCancelMove}>
            Cancel move
          </button>
        ) : null}
      </div>
      <p className="panel-note">
        Select or drag a numbered point on either map to highlight its match. Select an excluded
        point on the historic map to include it again. Use the buttons to move without dragging.
      </p>
    </section>
  );
}
