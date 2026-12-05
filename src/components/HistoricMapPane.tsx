import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent
} from "react";
import type {
  ControlPointRole,
  GroundControlPoint,
  HistoricMap,
  HistoricPixel
} from "../domain/types";
import { controlPointNumbers } from "../lib/controlPointNumbers";
import { historicPixelAfterDrag, releaseHistoricMarkerCapture } from "../lib/historicPointDrag";
import type { SuggestionPin } from "../lib/suggestionPins";

const minimumHistoricZoom = 1;
const maximumHistoricZoom = 4;
const historicZoomStep = 0.25;
const pointPlacementDragThreshold = 8;

export type HistoricMapInteractionMode = "place" | "navigate" | "suggest";

interface HistoricMapPaneProps {
  map: HistoricMap;
  controlPoints: GroundControlPoint[];
  interactionMode: HistoricMapInteractionMode;
  nextPointRole: ControlPointRole;
  onInteractionModeChange: (mode: HistoricMapInteractionMode) => void;
  onPointRoleChange: (role: ControlPointRole) => void;
  onClearPoints: () => void;
  pendingPoint?: HistoricPixel;
  movingPointId?: string;
  selectedPointId?: string;
  pointDragEnabled?: boolean;
  onSelectPoint?: (id: string) => void;
  onMovePoint?: (id: string, point: HistoricPixel) => void;
  onPick: (point: HistoricPixel) => void;
  suggestionPins: SuggestionPin[];
  suggestionEditingEnabled: boolean;
  editingSuggestion?: SuggestionPin;
  onEditingSuggestionChange: (pin: SuggestionPin | undefined) => void;
  onSaveSuggestion: (pin: SuggestionPin) => void;
  onDeleteSuggestion: (id: string) => void;
}

interface ViewportAnchor {
  x: number;
  y: number;
  viewportX: number;
  viewportY: number;
}

interface PanState {
  pointerId: number;
  clientX: number;
  clientY: number;
  scrollLeft: number;
  scrollTop: number;
}

interface PointPlacementPointerState {
  pointerId: number;
  clientX: number;
  clientY: number;
  moved: boolean;
}

interface MarkerDragState {
  id: string;
  pointerId: number;
  target: HTMLButtonElement;
  clientX: number;
  clientY: number;
  initial: HistoricPixel;
  displayed: { width: number; height: number };
  moved: boolean;
}

export function HistoricMapPane({
  map,
  controlPoints,
  interactionMode,
  nextPointRole,
  onInteractionModeChange,
  onPointRoleChange,
  onClearPoints,
  pendingPoint,
  movingPointId,
  selectedPointId,
  pointDragEnabled = true,
  onSelectPoint,
  onMovePoint,
  onPick,
  suggestionPins,
  suggestionEditingEnabled,
  editingSuggestion,
  onEditingSuggestionChange: setEditingSuggestion,
  onSaveSuggestion,
  onDeleteSuggestion
}: HistoricMapPaneProps) {
  const [zoom, setZoom] = useState(minimumHistoricZoom);
  const [isPanning, setIsPanning] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const suggestionEditorRef = useRef<HTMLDivElement>(null);
  const [suggestionEditorPosition, setSuggestionEditorPosition] = useState<{
    left: number;
    top: number;
    maxHeight: number;
    maxWidth: number;
  }>();
  const markerDragRef = useRef<MarkerDragState | undefined>(undefined);
  const [markerPreview, setMarkerPreview] = useState<{ id: string; pixel: HistoricPixel }>();
  const zoomRef = useRef(minimumHistoricZoom);
  const pendingViewportAnchorRef = useRef<ViewportAnchor | undefined>(undefined);
  const panStateRef = useRef<PanState | undefined>(undefined);
  const pointPlacementPointerRef = useRef<PointPlacementPointerState | undefined>(undefined);
  const suppressNextImageClickRef = useRef(false);
  const resetViewRef = useRef(false);
  const pointNumberById = controlPointNumbers(controlPoints);
  const zoomPercent = Math.round(zoom * 100);

  useEffect(() => {
    const stage = stageRef.current;
    const image = imageRef.current;
    const editor = suggestionEditorRef.current;
    if (!editingSuggestion || !stage || !image || !editor) return;
    function positionEditor() {
      if (!stage || !image || !editor || !editingSuggestion) return;
      const x = (image.clientWidth * editingSuggestion.historicPixel.x) / map.widthPx;
      const y = (image.clientHeight * editingSuggestion.historicPixel.y) / map.heightPx;
      const leftEdge = stage.scrollLeft + 4;
      const topEdge = stage.scrollTop + 4;
      const rightEdge = stage.scrollLeft + stage.clientWidth - editor.offsetWidth - 4;
      const bottomEdge = stage.scrollTop + stage.clientHeight - editor.offsetHeight - 4;
      const desiredLeft =
        x + editor.offsetWidth + 16 > stage.scrollLeft + stage.clientWidth
          ? x - editor.offsetWidth - 12
          : x + 12;
      const desiredTop =
        y + editor.offsetHeight + 16 > stage.scrollTop + stage.clientHeight
          ? y - editor.offsetHeight - 12
          : y + 12;
      setSuggestionEditorPosition({
        left: clamp(desiredLeft, leftEdge, Math.max(leftEdge, rightEdge)),
        top: clamp(desiredTop, topEdge, Math.max(topEdge, bottomEdge)),
        maxHeight: Math.max(50, stage.clientHeight - 8),
        maxWidth: Math.max(0, stage.clientWidth - 8)
      });
    }
    positionEditor();
    stage.addEventListener("scroll", positionEditor);
    window.addEventListener("resize", positionEditor);
    return () => {
      stage.removeEventListener("scroll", positionEditor);
      window.removeEventListener("resize", positionEditor);
    };
  }, [editingSuggestion, map.heightPx, map.widthPx, zoom]);

  useEffect(() => {
    function cancelMarkerDrag() {
      const drag = markerDragRef.current;
      if (!drag) return;
      markerDragRef.current = undefined;
      setMarkerPreview(undefined);
      releaseHistoricMarkerCapture(drag.target, drag.pointerId);
    }
    if (!pointDragEnabled) cancelMarkerDrag();
    function handleEscape(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape" || !markerDragRef.current) return;
      event.preventDefault();
      cancelMarkerDrag();
    }
    window.addEventListener("keydown", handleEscape);
    return () => {
      window.removeEventListener("keydown", handleEscape);
      cancelMarkerDrag();
    };
  }, [pointDragEnabled]);

  useEffect(() => {
    pendingViewportAnchorRef.current = undefined;
    resetViewRef.current = false;
    panStateRef.current = undefined;
    pointPlacementPointerRef.current = undefined;
    const previousDrag = markerDragRef.current;
    markerDragRef.current = undefined;
    if (previousDrag) releaseHistoricMarkerCapture(previousDrag.target, previousDrag.pointerId);
    setMarkerPreview(undefined);
    suppressNextImageClickRef.current = false;
    zoomRef.current = minimumHistoricZoom;
    setZoom(minimumHistoricZoom);
    setIsPanning(false);
    const stage = stageRef.current;
    if (stage) {
      stage.scrollLeft = 0;
      stage.scrollTop = 0;
    }
  }, [map.id]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) {
      return;
    }

    if (resetViewRef.current) {
      stage.scrollLeft = 0;
      stage.scrollTop = 0;
      resetViewRef.current = false;
      return;
    }

    const anchor = pendingViewportAnchorRef.current;
    if (!anchor) {
      return;
    }
    pendingViewportAnchorRef.current = undefined;
    stage.scrollLeft = clamp(
      anchor.x * stage.scrollWidth - anchor.viewportX,
      0,
      Math.max(0, stage.scrollWidth - stage.clientWidth)
    );
    stage.scrollTop = clamp(
      anchor.y * stage.scrollHeight - anchor.viewportY,
      0,
      Math.max(0, stage.scrollHeight - stage.clientHeight)
    );
  }, [zoom]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) {
      return;
    }
    const wheelTarget = stage;

    function handleNativeWheel(event: WheelEvent) {
      if (event.target instanceof Element && event.target.closest(".suggestion-editor")) return;
      if (event.deltaY === 0) {
        return;
      }

      event.preventDefault();
      if (markerDragRef.current) return;
      const bounds = wheelTarget.getBoundingClientRect();
      const anchor = viewportAnchor(
        wheelTarget,
        clamp(event.clientX - bounds.left, 0, wheelTarget.clientWidth),
        clamp(event.clientY - bounds.top, 0, wheelTarget.clientHeight)
      );
      const next = clamp(
        zoomRef.current + (event.deltaY < 0 ? historicZoomStep : -historicZoomStep),
        minimumHistoricZoom,
        maximumHistoricZoom
      );
      if (next === zoomRef.current) {
        return;
      }

      pendingViewportAnchorRef.current = anchor;
      zoomRef.current = next;
      setZoom(next);
    }

    wheelTarget.addEventListener("wheel", handleNativeWheel, { passive: false });
    return () => wheelTarget.removeEventListener("wheel", handleNativeWheel);
  }, []);

  function beginSuggestion(pixel: HistoricPixel) {
    if (!suggestionEditingEnabled || editingSuggestion || suggestionPins.length >= 100) return;
    setEditingSuggestion({ id: crypto.randomUUID(), historicPixel: pixel, comment: "" });
  }

  function pinViewportCenter() {
    const stage = stageRef.current;
    const image = imageRef.current;
    if (!stage || !image || image.clientWidth <= 0 || image.clientHeight <= 0) return;
    beginSuggestion({
      x: Math.round(
        clamp(
          ((stage.scrollLeft + stage.clientWidth / 2) / image.clientWidth) * map.widthPx,
          0,
          map.widthPx
        )
      ),
      y: Math.round(
        clamp(
          ((stage.scrollTop + stage.clientHeight / 2) / image.clientHeight) * map.heightPx,
          0,
          map.heightPx
        )
      )
    });
  }

  function handleImageClick(event: MouseEvent<HTMLImageElement>) {
    if (suppressNextImageClickRef.current) {
      suppressNextImageClickRef.current = false;
      return;
    }
    if (interactionMode !== "place" && interactionMode !== "suggest") {
      return;
    }
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = clamp(((event.clientX - bounds.left) / bounds.width) * map.widthPx, 0, map.widthPx);
    const y = clamp(((event.clientY - bounds.top) / bounds.height) * map.heightPx, 0, map.heightPx);
    const pixel = { x: Math.round(x), y: Math.round(y) };
    if (interactionMode === "suggest") {
      beginSuggestion(pixel);
    } else {
      onPick(pixel);
    }
  }

  function markerDragPixel(event: PointerEvent<HTMLButtonElement>, drag: MarkerDragState) {
    return historicPixelAfterDrag(
      drag.initial,
      { x: event.clientX - drag.clientX, y: event.clientY - drag.clientY },
      drag.displayed,
      { width: map.widthPx, height: map.heightPx }
    );
  }

  function startMarkerDrag(event: PointerEvent<HTMLButtonElement>, point: GroundControlPoint) {
    event.stopPropagation();
    if (!pointDragEnabled || event.button !== 0 || !event.isPrimary) return;
    const image = imageRef.current;
    if (!image) return;
    const bounds = image.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      return;
    }
    event.currentTarget.focus({ preventScroll: true });
    markerDragRef.current = {
      id: point.id,
      pointerId: event.pointerId,
      target: event.currentTarget,
      clientX: event.clientX,
      clientY: event.clientY,
      initial: point.historicPixel,
      displayed: { width: bounds.width, height: bounds.height },
      moved: false
    };
    onSelectPoint?.(point.id);
    event.preventDefault();
  }

  function moveMarkerDrag(event: PointerEvent<HTMLButtonElement>) {
    event.stopPropagation();
    const drag = markerDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (!pointDragEnabled) {
      markerDragRef.current = undefined;
      setMarkerPreview(undefined);
      releaseHistoricMarkerCapture(drag.target, drag.pointerId);
      return;
    }
    if (Math.hypot(event.clientX - drag.clientX, event.clientY - drag.clientY) >= 4) {
      drag.moved = true;
    }
    if (drag.moved) {
      const pixel = markerDragPixel(event, drag);
      setMarkerPreview(pixel ? { id: drag.id, pixel } : undefined);
    }
    event.preventDefault();
  }

  function finishMarkerDrag(event: PointerEvent<HTMLButtonElement>, cancel = false) {
    event.stopPropagation();
    const drag = markerDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    markerDragRef.current = undefined;
    setMarkerPreview(undefined);
    releaseHistoricMarkerCapture(drag.target, drag.pointerId);
    if (!cancel && pointDragEnabled && drag.moved) {
      const pixel = markerDragPixel(event, drag);
      if (pixel) onMovePoint?.(drag.id, pixel);
    }
  }

  function handleMarkerKeyDown(event: KeyboardEvent<HTMLButtonElement>, point: GroundControlPoint) {
    event.stopPropagation();
    if (event.key === "Escape" && markerDragRef.current?.id === point.id) {
      const drag = markerDragRef.current;
      markerDragRef.current = undefined;
      setMarkerPreview(undefined);
      releaseHistoricMarkerCapture(drag.target, drag.pointerId);
      event.preventDefault();
      return;
    }
    if (!pointDragEnabled) return;
    const step = event.shiftKey ? 10 : 1;
    const movement =
      event.key === "ArrowLeft"
        ? { x: -step, y: 0 }
        : event.key === "ArrowRight"
          ? { x: step, y: 0 }
          : event.key === "ArrowUp"
            ? { x: 0, y: -step }
            : event.key === "ArrowDown"
              ? { x: 0, y: step }
              : undefined;
    if (!movement) return;
    event.preventDefault();
    const pixel = historicPixelAfterDrag(
      point.historicPixel,
      movement,
      { width: map.widthPx, height: map.heightPx },
      { width: map.widthPx, height: map.heightPx }
    );
    if (pixel) {
      onSelectPoint?.(point.id);
      onMovePoint?.(point.id, pixel);
    }
  }

  function setHistoricZoom(nextZoom: number, anchor?: ViewportAnchor) {
    const next = clamp(nextZoom, minimumHistoricZoom, maximumHistoricZoom);
    if (next === zoomRef.current) {
      return;
    }

    const stage = stageRef.current;
    if (stage && !anchor) {
      anchor = viewportAnchor(stage, stage.clientWidth / 2, stage.clientHeight / 2);
    }
    if (anchor) {
      pendingViewportAnchorRef.current = anchor;
    }
    zoomRef.current = next;
    setZoom(next);
  }

  function handleZoomChange(event: ChangeEvent<HTMLInputElement>) {
    setHistoricZoom(Number(event.target.value));
  }

  function handleStagePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) {
      return;
    }

    if (interactionMode !== "navigate") {
      pointPlacementPointerRef.current = {
        pointerId: event.pointerId,
        clientX: event.clientX,
        clientY: event.clientY,
        moved: false
      };
      return;
    }

    const stage = event.currentTarget;
    stage.setPointerCapture(event.pointerId);
    panStateRef.current = {
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      scrollLeft: stage.scrollLeft,
      scrollTop: stage.scrollTop
    };
    setIsPanning(true);
    event.preventDefault();
  }

  function handleStagePointerMove(event: PointerEvent<HTMLDivElement>) {
    const pointPlacementPointer = pointPlacementPointerRef.current;
    if (pointPlacementPointer?.pointerId === event.pointerId) {
      const distance = Math.hypot(
        event.clientX - pointPlacementPointer.clientX,
        event.clientY - pointPlacementPointer.clientY
      );
      if (distance >= pointPlacementDragThreshold) {
        pointPlacementPointer.moved = true;
      }
      return;
    }

    const panState = panStateRef.current;
    if (!panState || panState.pointerId !== event.pointerId) {
      return;
    }
    const stage = event.currentTarget;
    stage.scrollLeft = panState.scrollLeft - (event.clientX - panState.clientX);
    stage.scrollTop = panState.scrollTop - (event.clientY - panState.clientY);
    event.preventDefault();
  }

  function finishStagePan(event: PointerEvent<HTMLDivElement>) {
    const pointPlacementPointer = pointPlacementPointerRef.current;
    if (pointPlacementPointer?.pointerId === event.pointerId) {
      pointPlacementPointerRef.current = undefined;
      if (pointPlacementPointer.moved) {
        suppressNextImageClickRef.current = true;
        window.setTimeout(() => {
          suppressNextImageClickRef.current = false;
        }, 0);
      }
      return;
    }

    const panState = panStateRef.current;
    if (!panState || panState.pointerId !== event.pointerId) {
      return;
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    panStateRef.current = undefined;
    setIsPanning(false);
  }

  function handleStageKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (interactionMode !== "navigate") {
      return;
    }

    const stage = event.currentTarget;
    const step = event.shiftKey ? Math.max(stage.clientWidth, stage.clientHeight) / 2 : 56;
    switch (event.key) {
      case "ArrowLeft":
        stage.scrollLeft -= step;
        break;
      case "ArrowRight":
        stage.scrollLeft += step;
        break;
      case "ArrowUp":
        stage.scrollTop -= step;
        break;
      case "ArrowDown":
        stage.scrollTop += step;
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  function resetHistoricView() {
    const stage = stageRef.current;
    if (zoomRef.current === minimumHistoricZoom) {
      if (stage) {
        stage.scrollLeft = 0;
        stage.scrollTop = 0;
      }
      return;
    }

    pendingViewportAnchorRef.current = undefined;
    resetViewRef.current = true;
    zoomRef.current = minimumHistoricZoom;
    setZoom(minimumHistoricZoom);
  }

  return (
    <section className="map-pane historic-pane" aria-label="Historical scan">
      <div className="pane-heading">
        <div>
          <p className="eyebrow">Step 1 · historic pixels</p>
          <h2>{map.title}</h2>
        </div>
        <span className="source-badge">Unwarped source</span>
      </div>
      <p className="pane-instruction" id="historic-map-interaction-help">
        {interactionMode === "place"
          ? "Place-points mode: scroll to zoom, then click a durable landmark and choose its counterpart on the modern map. Drag an existing marker to move it."
          : interactionMode === "suggest"
            ? "Suggestion mode: click the historic map to add a pin and write a comment about that location. Select a pin to edit or delete it."
            : "Move-around mode: scroll to zoom and drag the map to pan. Drag an existing marker to move it. Switch to Place points to add a landmark."}
      </p>
      <div className="historic-map-toolbar">
        <div className="historic-map-mode-control">
          <span className="historic-toolbar-label">Mode</span>
          <div className="historic-interaction-toggle" role="group" aria-label="Historic map mode">
            <button
              aria-pressed={interactionMode === "place"}
              className={
                interactionMode === "place"
                  ? "historic-interaction-button active"
                  : "historic-interaction-button"
              }
              onClick={() => onInteractionModeChange("place")}
              type="button"
            >
              Place points
            </button>
            <button
              aria-pressed={interactionMode === "suggest"}
              disabled={!suggestionEditingEnabled}
              className={
                interactionMode === "suggest"
                  ? "historic-interaction-button active"
                  : "historic-interaction-button"
              }
              onClick={() => onInteractionModeChange("suggest")}
              type="button"
            >
              Add suggestion pins
            </button>
            <button
              aria-pressed={interactionMode === "navigate"}
              className={
                interactionMode === "navigate"
                  ? "historic-interaction-button active"
                  : "historic-interaction-button"
              }
              onClick={() => onInteractionModeChange("navigate")}
              type="button"
            >
              Move around
            </button>
          </div>
        </div>
        {interactionMode === "place" ? (
          <div className="historic-point-role">
            <label className="historic-toolbar-label" htmlFor="next-point-role">
              Next point
            </label>
            <select
              id="next-point-role"
              onChange={(event) => onPointRoleChange(event.target.value as ControlPointRole)}
              value={nextPointRole}
            >
              <option value="fit">Fit point — builds transform</option>
              <option value="check">Independent check — validates transform</option>
            </select>
            <p className="historic-point-role-help">
              Fit points build the transform; use at least three well-distributed, non-collinear
              landmarks. Independent checks stay out of the fit and test its accuracy.
            </p>
          </div>
        ) : null}
        {interactionMode === "suggest" ? (
          <>
            <p className="historic-point-role-help">
              Save or cancel the open note before starting another. Saved notes for repository maps
              stay in this browser profile; avoid entering secrets. Local map notes stay in this tab
              only. If the image changes, recheck each pin location. {suggestionPins.length} of 100
              pins saved. To place a pin without a mouse, move the map and select Pin viewport
              center.
            </p>
            <button
              className="text-button"
              disabled={
                !suggestionEditingEnabled ||
                Boolean(editingSuggestion) ||
                suggestionPins.length >= 100
              }
              onClick={pinViewportCenter}
              type="button"
            >
              Pin viewport center
            </button>
          </>
        ) : null}
        <div className="historic-map-controls" role="group" aria-label="Historic map zoom controls">
          <span className="historic-zoom-label">Zoom</span>
          <button
            aria-label="Zoom out of historic map"
            className="historic-zoom-button"
            disabled={zoom <= minimumHistoricZoom}
            onClick={() => setHistoricZoom(zoom - historicZoomStep)}
            type="button"
          >
            −
          </button>
          <input
            aria-label="Historic map zoom"
            max={maximumHistoricZoom}
            min={minimumHistoricZoom}
            onChange={handleZoomChange}
            step={historicZoomStep}
            type="range"
            value={zoom}
          />
          <output aria-live="polite" className="historic-zoom-value">
            {zoomPercent}%
          </output>
          <button
            aria-label="Zoom in on historic map"
            className="historic-zoom-button"
            disabled={zoom >= maximumHistoricZoom}
            onClick={() => setHistoricZoom(zoom + historicZoomStep)}
            type="button"
          >
            +
          </button>
          <button className="historic-reset-button" onClick={resetHistoricView} type="button">
            Reset
          </button>
        </div>
        <button className="text-button clear-points-button" onClick={onClearPoints} type="button">
          Clear saved points
        </button>
      </div>
      <div
        aria-label={
          interactionMode === "place"
            ? "Historic map in point-placement mode"
            : interactionMode === "suggest"
              ? "Historic map in suggestion-pin mode"
              : "Historic map in move-around mode"
        }
        aria-describedby="historic-map-interaction-help"
        className={
          "historic-map-stage " +
          interactionMode +
          (zoom > minimumHistoricZoom ? " is-zoomed" : "") +
          (isPanning ? " is-panning" : "")
        }
        onPointerCancel={finishStagePan}
        onPointerDown={handleStagePointerDown}
        onPointerMove={handleStagePointerMove}
        onPointerUp={finishStagePan}
        onKeyDown={handleStageKeyDown}
        ref={stageRef}
        role="region"
        style={{ aspectRatio: map.widthPx + " / " + map.heightPx }}
        tabIndex={0}
      >
        <div className="historic-map-canvas" style={{ width: zoom * 100 + "%" }}>
          <img
            ref={imageRef}
            src={map.rawImageUrl}
            alt={map.title + " historical map"}
            draggable={false}
            onClick={handleImageClick}
          />
          {controlPoints.map((controlPoint) => (
            <button
              type="button"
              className={
                "point-marker " +
                controlPoint.role +
                (controlPoint.id === movingPointId ? " is-moving" : "") +
                (controlPoint.id === selectedPointId ? " is-selected" : "") +
                (!controlPoint.enabled ? " is-excluded" : "")
              }
              key={controlPoint.id}
              style={{
                left:
                  ((markerPreview?.id === controlPoint.id
                    ? markerPreview.pixel.x
                    : controlPoint.historicPixel.x) /
                    map.widthPx) *
                    100 +
                  "%",
                top:
                  ((markerPreview?.id === controlPoint.id
                    ? markerPreview.pixel.y
                    : controlPoint.historicPixel.y) /
                    map.heightPx) *
                    100 +
                  "%"
              }}
              aria-label={`${controlPoint.role === "fit" ? "Fit" : "Check"} ${pointNumberById.get(controlPoint.id)}: ${controlPoint.label}${controlPoint.enabled ? "" : ", excluded"}. ${interactionMode === "suggest" ? "Select to add a suggestion at this point." : "Select or use arrow keys to move."}`}
              aria-pressed={controlPoint.id === selectedPointId}
              aria-disabled={
                interactionMode === "suggest"
                  ? !suggestionEditingEnabled ||
                    Boolean(editingSuggestion) ||
                    suggestionPins.length >= 100
                  : !pointDragEnabled
              }
              onClick={(event) => {
                event.stopPropagation();
                if (interactionMode === "suggest") beginSuggestion(controlPoint.historicPixel);
                else if (pointDragEnabled) onSelectPoint?.(controlPoint.id);
              }}
              onPointerDown={(event) => {
                if (interactionMode === "suggest") event.stopPropagation();
                else startMarkerDrag(event, controlPoint);
              }}
              onPointerMove={moveMarkerDrag}
              onPointerUp={(event) => finishMarkerDrag(event)}
              onPointerCancel={(event) => finishMarkerDrag(event, true)}
              onLostPointerCapture={(event) => finishMarkerDrag(event, true)}
              onKeyDown={(event) => {
                if (interactionMode === "suggest") event.stopPropagation();
                else handleMarkerKeyDown(event, controlPoint);
              }}
              title={
                controlPoint.label +
                (controlPoint.id === movingPointId ? " (moving)" : "") +
                (!controlPoint.enabled ? " (excluded)" : "")
              }
            >
              {pointNumberById.get(controlPoint.id)}
            </button>
          ))}
          {suggestionPins.map((pin, index) => (
            <button
              key={pin.id}
              type="button"
              className="suggestion-pin"
              style={{
                left: (pin.historicPixel.x / map.widthPx) * 100 + "%",
                top: (pin.historicPixel.y / map.heightPx) * 100 + "%"
              }}
              aria-label={`Edit suggestion pin ${index + 1}`}
              title={`Suggestion ${index + 1}`}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                if (
                  suggestionEditingEnabled &&
                  (!editingSuggestion || editingSuggestion.id === pin.id)
                )
                  setEditingSuggestion({ ...pin });
              }}
            >
              {index + 1}
            </button>
          ))}
          {editingSuggestion && !suggestionPins.some((pin) => pin.id === editingSuggestion.id) ? (
            <span
              className="suggestion-pin"
              aria-hidden="true"
              style={{
                left: (editingSuggestion.historicPixel.x / map.widthPx) * 100 + "%",
                top: (editingSuggestion.historicPixel.y / map.heightPx) * 100 + "%"
              }}
            >
              {suggestionPins.length + 1}
            </span>
          ) : null}
          {editingSuggestion ? (
            <div
              className="suggestion-editor"
              ref={suggestionEditorRef}
              style={
                suggestionEditorPosition ?? {
                  left: (editingSuggestion.historicPixel.x / map.widthPx) * 100 + "%",
                  top: (editingSuggestion.historicPixel.y / map.heightPx) * 100 + "%"
                }
              }
              onPointerDown={(event) => event.stopPropagation()}
              onPointerMove={(event) => event.stopPropagation()}
              onPointerUp={(event) => event.stopPropagation()}
              onKeyDown={(event) => event.stopPropagation()}
            >
              <label htmlFor="suggestion-pin-comment">Suggestion at this location</label>
              <textarea
                id="suggestion-pin-comment"
                maxLength={2000}
                autoFocus
                value={editingSuggestion.comment}
                onChange={(event) =>
                  setEditingSuggestion({ ...editingSuggestion, comment: event.target.value })
                }
              />
              <div className="suggestion-editor-actions">
                {suggestionPins.some((pin) => pin.id === editingSuggestion.id) ? (
                  <button
                    type="button"
                    onClick={() => {
                      onDeleteSuggestion(editingSuggestion.id);
                      setEditingSuggestion(undefined);
                    }}
                  >
                    Delete
                  </button>
                ) : null}
                <button type="button" onClick={() => setEditingSuggestion(undefined)}>
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!editingSuggestion.comment.trim()}
                  onClick={() => {
                    onSaveSuggestion({
                      ...editingSuggestion,
                      comment: editingSuggestion.comment.trim()
                    });
                    setEditingSuggestion(undefined);
                  }}
                >
                  Save
                </button>
              </div>
            </div>
          ) : null}
          {pendingPoint ? (
            <span
              className="point-marker pending"
              style={{
                left: (pendingPoint.x / map.widthPx) * 100 + "%",
                top: (pendingPoint.y / map.heightPx) * 100 + "%"
              }}
            >
              ?
            </span>
          ) : null}
        </div>
      </div>
      <div className="historic-map-footer">
        <div className="historic-map-key" aria-label="Control point roles">
          <span>
            <i aria-hidden="true" className="point-key fit" /> Fit point: builds transform
          </span>
          <span>
            <i aria-hidden="true" className="point-key check" /> Independent check: validates it
          </span>
        </div>
        <div className="pane-footer">
          <span>
            {map.widthPx.toLocaleString()} × {map.heightPx.toLocaleString()} px
          </span>
          <span>
            {map.mapDate} · {map.sheet}
          </span>
        </div>
      </div>
    </section>
  );
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), maximum);
}

function viewportAnchor(
  stage: HTMLDivElement,
  viewportX: number,
  viewportY: number
): ViewportAnchor {
  return {
    x: (stage.scrollLeft + viewportX) / Math.max(stage.scrollWidth, 1),
    y: (stage.scrollTop + viewportY) / Math.max(stage.scrollHeight, 1),
    viewportX,
    viewportY
  };
}
