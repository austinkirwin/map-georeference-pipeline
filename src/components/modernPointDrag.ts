import type maplibregl from "maplibre-gl";
import type { GroundControlPoint, MapCoordinate } from "../domain/types";

interface ModernPointDragOptions {
  map: maplibregl.Map;
  isEnabled: () => boolean;
  getPoints: () => GroundControlPoint[];
  getSelectedId: () => string | undefined;
  onSelect: (id: string) => void;
  onDrop: (id: string, location: MapCoordinate) => void;
  onPreview: (
    points: GroundControlPoint[],
    selectedId: string | undefined,
    movingId?: string
  ) => void;
}

interface DragState {
  pointerId: number;
  pointerType: string;
  id: string;
  startX: number;
  startY: number;
  markerX: number;
  markerY: number;
  moved: boolean;
  panWasEnabled: boolean;
}

/** Select or drag an existing modern marker without turning it into a new map pick. */
export function installModernPointDrag(options: ModernPointDragOptions) {
  const { map } = options;
  const canvas = map.getCanvas();
  const container = map.getCanvasContainer();
  let drag: DragState | undefined;

  function pixelAt(event: PointerEvent): [number, number] {
    const bounds = canvas.getBoundingClientRect();
    return [event.clientX - bounds.left, event.clientY - bounds.top];
  }

  function locationAt(event: PointerEvent, state: DragState): MapCoordinate {
    const point = map
      .unproject([
        state.markerX + event.clientX - state.startX,
        state.markerY + event.clientY - state.startY
      ])
      .wrap();
    return { longitude: point.lng, latitude: point.lat, crs: "EPSG:4326" };
  }

  function pointAt(pixel: [number, number]): string | undefined {
    if (!map.getLayer("control-points")) return undefined;
    const tolerance = 4;
    const bounds: [[number, number], [number, number]] = [
      [pixel[0] - tolerance, pixel[1] - tolerance],
      [pixel[0] + tolerance, pixel[1] + tolerance]
    ];
    const availableIds = new Set(options.getPoints().map((point) => point.id));
    const ids = map
      .queryRenderedFeatures(bounds, { layers: ["control-points"] })
      .map((feature) => feature.properties?.id)
      .filter((id): id is string => typeof id === "string" && availableIds.has(id));
    const selected = options.getSelectedId();
    return selected && ids.includes(selected) ? selected : ids[0];
  }

  function finish(event?: PointerEvent) {
    if (!drag || (event && event.pointerId !== drag.pointerId)) return;
    const completed = drag;
    drag = undefined;
    if (canvas.hasPointerCapture(completed.pointerId))
      canvas.releasePointerCapture(completed.pointerId);
    if (completed.panWasEnabled) map.dragPan.enable();
    canvas.style.cursor = "";
    options.onPreview(options.getPoints(), options.getSelectedId());
    if (event && completed.moved && options.isEnabled()) {
      options.onDrop(completed.id, locationAt(event, completed));
    }
  }

  function onPointerDown(event: PointerEvent) {
    if (drag || !options.isEnabled() || !event.isPrimary || event.button !== 0) return;
    const id = pointAt(pixelAt(event));
    if (!id) return;
    const point = options.getPoints().find((candidate) => candidate.id === id);
    if (!point) return;
    const marker = map.project([point.modernLocation.longitude, point.modernLocation.latitude]);
    const panWasEnabled = map.dragPan.isEnabled();
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      return;
    }
    drag = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      id,
      startX: event.clientX,
      startY: event.clientY,
      markerX: marker.x,
      markerY: marker.y,
      moved: false,
      panWasEnabled
    };
    options.onSelect(id);
    options.onPreview(options.getPoints(), id, id);
    event.preventDefault();
    map.stop();
    if (panWasEnabled) map.dragPan.disable();
    canvas.style.cursor = "grabbing";
  }

  function onPointerMove(event: PointerEvent) {
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (!options.isEnabled()) return finish();
    if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 4)
      return;
    drag.moved = true;
    const location = locationAt(event, drag);
    const points = options
      .getPoints()
      .map((point) => (point.id === drag?.id ? { ...point, modernLocation: location } : point));
    options.onPreview(points, drag.id, drag.id);
    event.preventDefault();
  }

  function onPointerUp(event: PointerEvent) {
    finish(event);
  }
  function onPointerCancel(event: PointerEvent) {
    if (drag?.pointerId === event.pointerId) finish();
  }
  function onEscape(event: KeyboardEvent) {
    if (drag && event.key === "Escape") {
      event.preventDefault();
      finish();
    }
  }
  function suppressTouch(event: TouchEvent) {
    if (drag?.pointerType !== "touch") return;
    if (event.cancelable) event.preventDefault();
    event.stopPropagation();
  }

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerCancel);
  canvas.addEventListener("lostpointercapture", onPointerCancel);
  window.addEventListener("keydown", onEscape);
  for (const type of ["touchstart", "touchmove", "touchend", "touchcancel"] as const)
    container.addEventListener(type, suppressTouch, { capture: true, passive: false });

  return {
    isMarkerAt: (pixel: [number, number]) => options.isEnabled() && pointAt(pixel) !== undefined,
    cancel: () => finish(),
    dispose: () => {
      finish();
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerCancel);
      canvas.removeEventListener("lostpointercapture", onPointerCancel);
      window.removeEventListener("keydown", onEscape);
      for (const type of ["touchstart", "touchmove", "touchend", "touchcancel"] as const)
        container.removeEventListener(type, suppressTouch, true);
    }
  };
}
