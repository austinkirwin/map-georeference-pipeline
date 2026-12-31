import {
  useEffect,
  useRef,
  useState,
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
import { findingHistoricPixel, findingViewportFraction } from "../lib/aiFindingLocation";
import type { RevisionFinding } from "../lib/reviewRevision";
import { historicPixelAfterDrag, releaseHistoricMarkerCapture } from "../lib/historicPointDrag";
import {
  inverseRotateMovement,
  rotatedImagePixel,
  type HistoricRotation
} from "../lib/historicRotation";
import "./HistoricCursor.css";

const minimumHistoricZoom = 1;
const maximumHistoricZoom = 4;
const historicZoomStep = 0.25;
const pointPlacementDragThreshold = 8;
// Keep in sync with the side-by-side stage height in styles.css. At 100% zoom,
// the rotated scan fits inside that height without changing its proportions.
const sideBySideStageHeightVh = 60;

export function historicCanvasMaxWidthVh(
  width: number,
  height: number,
  rotation: HistoricRotation,
  zoom: number
) {
  const aspectRatio = rotation % 180 === 0 ? width / height : height / width;
  return sideBySideStageHeightVh * aspectRatio * zoom;
}

export type HistoricMapInteractionMode = "place" | "navigate";

interface HistoricMapPaneProps {
  map: HistoricMap;
  controlPoints: GroundControlPoint[];
  findingFocus?: { finding: RevisionFinding; sequence: number };
  findingFocusIsReviewer?: boolean;
  interactionMode: HistoricMapInteractionMode;
  nextPointRole: ControlPointRole;
  onInteractionModeChange: (mode: HistoricMapInteractionMode) => void;
  onPointRoleChange: (role: ControlPointRole) => void;
  onClearPoints: () => void;
  pendingPoint?: HistoricPixel;
  movingPointId?: string;
  selectedPointId?: string;
  pointDragEnabled?: boolean;
  removePointMode?: boolean;
  removePointAvailable?: boolean;
  onRemovePointModeChange?: (enabled: boolean) => void;
  onRemovePoint?: (id: string) => void;
  onSelectPoint?: (id: string) => void;
  onMovePoint?: (id: string, point: HistoricPixel) => void;
  onPick: (point: HistoricPixel) => void;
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
  rotation: HistoricRotation;
  moved: boolean;
}

export function HistoricMapPane({
  map,
  controlPoints,
  findingFocus,
  findingFocusIsReviewer = false,
  interactionMode,
  nextPointRole,
  onInteractionModeChange,
  onPointRoleChange,
  onClearPoints,
  pendingPoint,
  movingPointId,
  selectedPointId,
  pointDragEnabled = true,
  removePointMode = false,
  removePointAvailable = false,
  onRemovePointModeChange,
  onRemovePoint,
  onSelectPoint,
  onMovePoint,
  onPick
}: HistoricMapPaneProps) {
  const [zoom, setZoom] = useState(minimumHistoricZoom);
  const [rotation, setRotation] = useState<HistoricRotation>(0);
  const [isPanning, setIsPanning] = useState(false);
  const [cursorReadout, setCursorReadout] = useState<
    { pixel: HistoricPixel; left: number; top: number } | undefined
  >();
  const stageRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const pointsRef = useRef(controlPoints);
  pointsRef.current = controlPoints;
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
  const displayHeight = map.reviewDisplayHeightPx ?? map.heightPx;
  const findingPixel = findingFocus
    ? findingHistoricPixel(findingFocus.finding, controlPoints)
    : undefined;
  const findingVisible =
    findingPixel && findingViewportFraction(findingPixel, map.widthPx, displayHeight, rotation);

  useEffect(() => {
    if (!findingFocus) return;
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    const pixel = findingHistoricPixel(findingFocus.finding, pointsRef.current);
    const fraction = pixel && findingViewportFraction(pixel, map.widthPx, displayHeight, rotation);
    if (!stage || !canvas || !fraction) return;
    const stageBounds = stage.getBoundingClientRect();
    const bounds = canvas.getBoundingClientRect();
    stage.scrollLeft +=
      bounds.left - stageBounds.left + fraction.x * bounds.width - stage.clientWidth / 2;
    stage.scrollTop +=
      bounds.top - stageBounds.top + fraction.y * bounds.height - stage.clientHeight / 2;
  }, [findingFocus, map.widthPx, displayHeight, rotation]);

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
    setRotation(0);
    setIsPanning(false);
    setCursorReadout(undefined);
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
    const canvas = stage.firstElementChild as HTMLElement | null;
    const canvasWidth = canvas?.offsetWidth || stage.scrollWidth;
    const canvasHeight = canvas?.offsetHeight || stage.scrollHeight;
    stage.scrollLeft = clamp(
      (canvas?.offsetLeft ?? 0) + anchor.x * canvasWidth - anchor.viewportX,
      0,
      Math.max(0, stage.scrollWidth - stage.clientWidth)
    );
    stage.scrollTop = clamp(
      (canvas?.offsetTop ?? 0) + anchor.y * canvasHeight - anchor.viewportY,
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

  function handleImageClick(event: MouseEvent<HTMLImageElement>) {
    if (suppressNextImageClickRef.current) {
      suppressNextImageClickRef.current = false;
      return;
    }
    if (interactionMode !== "place") {
      return;
    }
    const pixel = rotatedImagePixel(
      { x: event.clientX, y: event.clientY },
      event.currentTarget.getBoundingClientRect(),
      { width: map.widthPx, height: map.heightPx },
      rotation
    );
    if (pixel && pixel.y <= displayHeight) onPick(pixel);
  }

  function markerDragPixel(event: PointerEvent<HTMLButtonElement>, drag: MarkerDragState) {
    const pixel = historicPixelAfterDrag(
      drag.initial,
      inverseRotateMovement(
        { x: event.clientX - drag.clientX, y: event.clientY - drag.clientY },
        drag.rotation
      ),
      drag.displayed,
      { width: map.widthPx, height: map.heightPx }
    );
    return pixel && pixel.y <= displayHeight ? pixel : undefined;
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
      displayed:
        rotation % 180 === 0
          ? { width: bounds.width, height: bounds.height }
          : { width: bounds.height, height: bounds.width },
      rotation,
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
    if (event.key === "Escape" && removePointMode) {
      event.preventDefault();
      onRemovePointModeChange?.(false);
      return;
    }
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
      inverseRotateMovement(movement, rotation),
      { width: map.widthPx, height: map.heightPx },
      { width: map.widthPx, height: map.heightPx }
    );
    if (pixel && pixel.y <= displayHeight) {
      onSelectPoint?.(point.id);
      onMovePoint?.(point.id, pixel);
    }
  }

  function setHistoricZoom(nextZoom: number, anchor?: ViewportAnchor) {
    const next = clamp(nextZoom, minimumHistoricZoom, maximumHistoricZoom);
    if (next === zoomRef.current) {
      return;
    }
    setCursorReadout(undefined);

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

  function handleStagePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) {
      return;
    }

    if (interactionMode === "place") {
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

  function updateCursorReadout(event: PointerEvent<HTMLDivElement>) {
    // A touch has no hovering cursor. Hide the readout while the image moves.
    if (event.pointerType === "touch" || panStateRef.current) {
      setCursorReadout(undefined);
      return;
    }
    const image = imageRef.current;
    const stage = event.currentTarget.getBoundingClientRect();
    if (
      !image ||
      event.clientX < stage.left ||
      event.clientX > stage.right ||
      event.clientY < stage.top ||
      event.clientY > stage.bottom
    ) {
      setCursorReadout(undefined);
      return;
    }
    const pixel = rotatedImagePixel(
      { x: event.clientX, y: event.clientY },
      image.getBoundingClientRect(),
      { width: map.widthPx, height: map.heightPx },
      rotation
    );
    setCursorReadout(
      pixel && pixel.y <= displayHeight
        ? {
            pixel,
            left: Math.max(0, Math.min(event.clientX + 14, window.innerWidth - 130)),
            top: Math.max(0, Math.min(event.clientY + 18, window.innerHeight - 28))
          }
        : undefined
    );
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
    setCursorReadout(undefined);
    event.preventDefault();
  }

  function resetHistoricView() {
    setCursorReadout(undefined);
    setRotation(0);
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

  function rotateHistoricView() {
    const drag = markerDragRef.current;
    if (drag) {
      markerDragRef.current = undefined;
      releaseHistoricMarkerCapture(drag.target, drag.pointerId);
      setMarkerPreview(undefined);
    }
    pendingViewportAnchorRef.current = undefined;
    setCursorReadout(undefined);
    setRotation((current) => ((current + 90) % 360) as HistoricRotation);
    if (stageRef.current) {
      stageRef.current.scrollLeft = 0;
      stageRef.current.scrollTop = 0;
    }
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
        {removePointMode
          ? "Remove mode: click a numbered landmark to remove both its historic and modern points."
          : interactionMode === "place"
            ? "Place mode: scroll to zoom, then click a durable landmark and choose its counterpart on the modern map. Drag an existing marker to move it."
            : "Move mode: scroll to zoom and drag the map to pan. Drag an existing marker to move it. Switch to Place to add a landmark."}
        {" Hover over the scan to see its original pixel coordinates (x, y)."}
        {map.reviewDisplayHeightPx
          ? " Showing the upper review panel; coordinates refer to the full source image."
          : ""}
      </p>
      <div className="historic-toolbar-spacer" aria-hidden="true" />
      <div className="historic-map-frame">
        <div className="historic-map-toolbar" role="group" aria-label="Historic map controls">
          <div className="historic-toolbar-group" role="group" aria-label="Historic map mode">
            <button
              type="button"
              aria-label="Place points"
              aria-pressed={!removePointMode && interactionMode === "place"}
              onClick={() => onInteractionModeChange("place")}
            >
              Place
            </button>
            <button
              type="button"
              aria-label="Move around"
              aria-pressed={!removePointMode && interactionMode === "navigate"}
              onClick={() => onInteractionModeChange("navigate")}
            >
              Move
            </button>
          </div>
          <button
            type="button"
            className="historic-remove-toggle"
            aria-label="Remove a point pair"
            aria-pressed={removePointMode}
            disabled={!removePointAvailable && !removePointMode}
            onClick={() => onRemovePointModeChange?.(!removePointMode)}
          >
            {removePointMode ? "Cancel remove" : "Remove"}
          </button>
          <div className="historic-toolbar-group" role="group" aria-label="Next point type">
            <button
              type="button"
              aria-label="Fit point — builds the transform"
              aria-pressed={nextPointRole === "fit"}
              title="Fit point — builds the transform"
              onClick={() => {
                onPointRoleChange("fit");
                onInteractionModeChange("place");
              }}
            >
              Fit
            </button>
            <button
              type="button"
              aria-label="Independent check point — tests the transform"
              aria-pressed={nextPointRole === "check"}
              title="Independent check — tests the transform"
              onClick={() => {
                onPointRoleChange("check");
                onInteractionModeChange("place");
              }}
            >
              Check
            </button>
          </div>
          <div className="historic-toolbar-group" role="group" aria-label="Historic map zoom">
            <button
              type="button"
              aria-label="Zoom out of historic map"
              title="Zoom out"
              disabled={zoom <= minimumHistoricZoom}
              onClick={() => setHistoricZoom(zoom - historicZoomStep)}
            >
              −
            </button>
            <output aria-live="polite" className="historic-zoom-value" aria-label="Zoom level">
              {zoomPercent}%
            </output>
            <button
              type="button"
              aria-label="Zoom in on historic map"
              title="Zoom in"
              disabled={zoom >= maximumHistoricZoom}
              onClick={() => setHistoricZoom(zoom + historicZoomStep)}
            >
              +
            </button>
          </div>
          <div
            className="historic-toolbar-group"
            role="group"
            aria-label="Historic map orientation"
          >
            <button
              type="button"
              aria-label="Rotate historic map clockwise 90 degrees"
              title="Rotate clockwise 90 degrees"
              onClick={rotateHistoricView}
            >
              ↻
            </button>
            <output aria-live="polite" className="historic-zoom-value" aria-label="Rotation">
              {rotation}°
            </output>
            <button type="button" onClick={resetHistoricView} title="Reset zoom and rotation">
              Reset
            </button>
          </div>
          <button
            type="button"
            onClick={onClearPoints}
            aria-label="Clear saved points"
            title="Clear saved points"
          >
            Clear
          </button>
        </div>
        <div
          aria-label={
            interactionMode === "place"
              ? "Historic map in point-placement mode"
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
          onPointerMoveCapture={updateCursorReadout}
          onPointerLeave={() => setCursorReadout(undefined)}
          onPointerMove={handleStagePointerMove}
          onPointerUp={finishStagePan}
          onScroll={() => setCursorReadout(undefined)}
          onKeyDown={handleStageKeyDown}
          ref={stageRef}
          role="region"
          style={{
            aspectRatio:
              rotation % 180 === 0
                ? map.widthPx + " / " + displayHeight
                : displayHeight + " / " + map.widthPx
          }}
          tabIndex={0}
        >
          <div
            style={{
              width: zoom * 100 + "%",
              maxWidth: historicCanvasMaxWidthVh(map.widthPx, displayHeight, rotation, zoom) + "vh",
              aspectRatio:
                rotation % 180 === 0
                  ? map.widthPx + " / " + displayHeight
                  : displayHeight + " / " + map.widthPx,
              position: "relative"
            }}
          >
            <div
              className="historic-map-canvas"
              ref={canvasRef}
              style={{
                position: "absolute",
                minWidth: 0,
                left: "50%",
                top: "50%",
                width: rotation % 180 === 0 ? "100%" : (map.widthPx / displayHeight) * 100 + "%",
                aspectRatio: map.widthPx + " / " + displayHeight,
                overflow: map.reviewDisplayHeightPx ? "hidden" : "visible",
                transform: `translate(-50%, -50%) rotate(${rotation}deg)`
              }}
            >
              <img
                ref={imageRef}
                src={map.rawImageUrl}
                alt={map.title + " historical map"}
                draggable={false}
                onClick={handleImageClick}
              />
              {findingVisible && findingPixel ? (
                <span
                  className={
                    findingFocusIsReviewer
                      ? "ai-finding-pin reviewer-finding-pin"
                      : "ai-finding-pin"
                  }
                  aria-label={
                    findingFocusIsReviewer ? "Selected reviewer pin" : "Selected AI finding"
                  }
                  style={{
                    left: (findingPixel.x / map.widthPx) * 100 + "%",
                    top: (findingPixel.y / displayHeight) * 100 + "%",
                    transform: `translate(0.5rem, calc(-100% - 0.5rem)) rotate(${-rotation}deg)`
                  }}
                >
                  {findingFocusIsReviewer ? "R" : "AI"}
                </span>
              ) : null}
              {controlPoints
                .filter((controlPoint) => controlPoint.historicPixel.y <= displayHeight)
                .map((controlPoint) => (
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
                      transform: `translate(-50%, -50%) rotate(${-rotation}deg)`,
                      top:
                        ((markerPreview?.id === controlPoint.id
                          ? markerPreview.pixel.y
                          : controlPoint.historicPixel.y) /
                          displayHeight) *
                          100 +
                        "%"
                    }}
                    aria-label={`${controlPoint.role === "fit" ? "Fit" : "Check"} ${pointNumberById.get(controlPoint.id)}: ${controlPoint.label}${controlPoint.enabled ? "" : ", excluded"}. ${removePointMode ? "Select to remove both points." : "Select or use arrow keys to move."}`}
                    aria-pressed={controlPoint.id === selectedPointId}
                    aria-disabled={!pointDragEnabled && !removePointMode}
                    onClick={(event) => {
                      event.stopPropagation();
                      if (removePointMode) onRemovePoint?.(controlPoint.id);
                      else if (pointDragEnabled) onSelectPoint?.(controlPoint.id);
                    }}
                    onPointerDown={(event) => startMarkerDrag(event, controlPoint)}
                    onPointerMove={moveMarkerDrag}
                    onPointerUp={(event) => finishMarkerDrag(event)}
                    onPointerCancel={(event) => finishMarkerDrag(event, true)}
                    onLostPointerCapture={(event) => finishMarkerDrag(event, true)}
                    onKeyDown={(event) => handleMarkerKeyDown(event, controlPoint)}
                    title={
                      controlPoint.label +
                      (controlPoint.id === movingPointId ? " (moving)" : "") +
                      (!controlPoint.enabled ? " (excluded)" : "")
                    }
                  >
                    {pointNumberById.get(controlPoint.id)}
                  </button>
                ))}
              {pendingPoint && pendingPoint.y <= displayHeight ? (
                <span
                  className="point-marker pending"
                  style={{
                    transform: `translate(-50%, -50%) rotate(${-rotation}deg)`,
                    left: (pendingPoint.x / map.widthPx) * 100 + "%",
                    top: (pendingPoint.y / displayHeight) * 100 + "%"
                  }}
                >
                  ?
                </span>
              ) : null}
            </div>
          </div>
        </div>
      </div>
      {cursorReadout ? (
        <span
          aria-hidden="true"
          className="historic-cursor-readout"
          style={{ left: cursorReadout.left, top: cursorReadout.top }}
        >
          x: {cursorReadout.pixel.x}, y: {cursorReadout.pixel.y}
        </span>
      ) : null}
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

export function viewportAnchor(
  stage: HTMLDivElement,
  viewportX: number,
  viewportY: number
): ViewportAnchor {
  const canvas = stage.firstElementChild as HTMLElement | null;
  return {
    x: clamp(
      (stage.scrollLeft + viewportX - (canvas?.offsetLeft ?? 0)) /
        Math.max(canvas?.offsetWidth || stage.scrollWidth, 1),
      0,
      1
    ),
    y: clamp(
      (stage.scrollTop + viewportY - (canvas?.offsetTop ?? 0)) /
        Math.max(canvas?.offsetHeight || stage.scrollHeight, 1),
      0,
      1
    ),
    viewportX,
    viewportY
  };
}
