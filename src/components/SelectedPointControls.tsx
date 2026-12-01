import type { GroundControlPoint } from "../domain/types";
import { controlPointNumbers } from "../lib/controlPointNumbers";

interface SelectedPointControlsProps {
  points: GroundControlPoint[];
  selectedId?: string;
  movingPoint?: { id: string; side: "historic" | "modern" };
  disabled?: boolean;
  onSelect: (id: string | undefined) => void;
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
  onSelect,
  onToggle,
  onMove,
  onCancelMove
}: SelectedPointControlsProps) {
  const selected = points.find((point) => point.id === selectedId);
  const numbers = controlPointNumbers(points);
  return (
    <section className="selected-point-controls" aria-label="Selected landmark">
      <label htmlFor="selected-edit-point">Selected landmark</label>
      <select
        id="selected-edit-point"
        value={selected?.id ?? ""}
        onChange={(event) => onSelect(event.target.value || undefined)}
        disabled={disabled || Boolean(movingPoint) || points.length === 0}
      >
        <option value="">Select a point on either map</option>
        {points.map((point) => (
          <option key={point.id} value={point.id}>
            {point.role === "fit" ? "Fit" : "Check"} {numbers.get(point.id)} · {point.label}
            {point.enabled ? "" : " (excluded)"}
          </option>
        ))}
      </select>
      {selected ? (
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
      ) : null}
      <p className="panel-note">
        Select or drag a numbered point on either map to highlight its match. You can also select an
        excluded point here and include it again. Use the buttons to move without dragging.
      </p>
    </section>
  );
}
