import { afterEach, describe, expect, it, vi } from "vitest";
import type maplibregl from "maplibre-gl";
import type { GroundControlPoint } from "../domain/types";
import type { AffineTransform } from "../lib/georeference";
import type { ResidualVector } from "../lib/residualVectors";
import { installComparisonDrag } from "./ModernMapPane";

type Listener = (event: never) => void;

class FakeTarget {
  listeners = new Map<string, Set<Listener>>();

  addEventListener(type: string, listener: Listener) {
    const listeners = this.listeners.get(type) ?? new Set<Listener>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: Listener) {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, event: object) {
    for (const listener of this.listeners.get(type) ?? []) listener(event as never);
  }
}

class FakeCanvas extends FakeTarget {
  style = { cursor: "" };
  captured: number | undefined;

  getBoundingClientRect() {
    return { left: 0, top: 0 };
  }

  setPointerCapture(id: number) {
    this.captured = id;
  }

  hasPointerCapture(id: number) {
    return this.captured === id;
  }

  releasePointerCapture(id: number) {
    if (this.captured === id) this.captured = undefined;
  }
}

function pointer(x: number, y: number, pointerType = "mouse") {
  return {
    pointerId: 1,
    pointerType,
    isPrimary: true,
    button: 0,
    clientX: x,
    clientY: y,
    preventDefault: vi.fn()
  };
}

function setup(options: { side?: "historic" | "modern"; panEnabled?: boolean } = {}) {
  const fakeWindow = new FakeTarget();
  vi.stubGlobal("window", fakeWindow);
  const canvas = new FakeCanvas();
  const container = new FakeTarget();
  const observedSource = { setData: vi.fn() };
  const predictedSource = { setData: vi.fn() };
  const dragPan = {
    enabled: options.panEnabled ?? true,
    isEnabled() {
      return this.enabled;
    },
    enable() {
      this.enabled = true;
    },
    disable() {
      this.enabled = false;
    }
  };
  const map = {
    style: {},
    dragPan,
    getCanvas: () => canvas,
    getCanvasContainer: () => container,
    getLayer: () => ({}),
    getSource: (id: string) => (id === "control-points" ? observedSource : predictedSource),
    queryRenderedFeatures: vi.fn(() => [
      { properties: { id: "first" } },
      { properties: { id: "selected" } }
    ]),
    unproject: ([x, y]: [number, number]) => ({ wrap: () => ({ lng: x, lat: y }) }),
    stop: vi.fn()
  };
  const transform: AffineTransform = { parameters: [1, 0, 0, 0, -1, 0] };
  const points: GroundControlPoint[] = ["first", "selected"].map((id) => ({
    id,
    label: id,
    kind: "other",
    role: "fit",
    confidence: "medium",
    enabled: true,
    historicPixel: { x: 1, y: 2 },
    modernLocation: { longitude: 1, latitude: 2, crs: "EPSG:4326" }
  }));
  const vectors: ResidualVector[] = points.map((point) => ({
    id: point.id,
    label: point.label,
    role: point.role,
    predicted: [1, 2],
    observed: [1, 2],
    dxProjectedMeters: 0,
    dyProjectedMeters: 0,
    residualProjectedMeters: 0
  }));
  const onDrop = vi.fn();
  const state = { side: options.side ?? "modern", enabled: true };
  const installer = installComparisonDrag({
    map: map as unknown as maplibregl.Map,
    getSide: () => state.side,
    isEnabled: () => state.enabled,
    getTransform: () => transform,
    getPoints: () => points,
    getVectors: () => vectors,
    getSelectedId: () => "selected",
    onDrop
  });
  return {
    canvas,
    container,
    fakeWindow,
    dragPan,
    map,
    transform,
    onDrop,
    installer,
    observedSource,
    predictedSource,
    state
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("comparison point dragging", () => {
  it("moves the selected overlapping modern endpoint only after a real drag", () => {
    const { canvas, dragPan, map, transform, onDrop, installer, observedSource } = setup();
    canvas.dispatch("pointerdown", pointer(1, 2));
    expect(dragPan.enabled).toBe(false);
    expect(map.queryRenderedFeatures).toHaveBeenCalledWith([1, 2], { layers: ["control-points"] });
    canvas.dispatch("pointermove", pointer(12, 13));
    expect(observedSource.setData).toHaveBeenCalled();
    canvas.dispatch("pointerup", pointer(12, 13));
    expect(onDrop).toHaveBeenCalledOnce();
    expect(onDrop).toHaveBeenCalledWith(
      "selected",
      "modern",
      { longitude: 12, latitude: 13, crs: "EPSG:4326" },
      transform
    );
    expect(onDrop.mock.calls[0][3]).not.toBe(transform);
    expect(dragPan.enabled).toBe(true);
    expect(canvas.captured).toBeUndefined();
    installer.dispose();
  });

  it("does not commit a click or an Escape-cancelled historic drag and restores the preview", () => {
    const { canvas, fakeWindow, dragPan, map, onDrop, installer, predictedSource } = setup({
      side: "historic"
    });
    canvas.dispatch("pointerdown", pointer(1, 2));
    expect(map.queryRenderedFeatures).toHaveBeenCalledWith([1, 2], {
      layers: ["point-comparison-predicted"]
    });
    canvas.dispatch("pointerup", pointer(2, 3));
    expect(onDrop).not.toHaveBeenCalled();
    canvas.dispatch("pointerdown", pointer(1, 2));
    canvas.dispatch("pointermove", pointer(20, 25));
    fakeWindow.dispatch("keydown", { key: "Escape", preventDefault: vi.fn() });
    expect(onDrop).not.toHaveBeenCalled();
    expect(dragPan.enabled).toBe(true);
    const last = predictedSource.setData.mock.calls.at(-1)?.[0];
    expect(last.features[0].geometry.coordinates).toEqual([
      [1, 2],
      [1, 2]
    ]);
    installer.dispose();
  });

  it("cancels a touch drag and preserves a previously disabled pan state on disposal", () => {
    const { canvas, container, dragPan, onDrop, installer } = setup({ panEnabled: false });
    canvas.dispatch("pointerdown", pointer(1, 2, "touch"));
    const touch = { cancelable: true, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    container.dispatch("touchmove", touch);
    expect(touch.preventDefault).toHaveBeenCalled();
    expect(touch.stopPropagation).toHaveBeenCalled();
    canvas.dispatch("pointermove", pointer(15, 20, "touch"));
    canvas.dispatch("pointercancel", pointer(15, 20, "touch"));
    expect(onDrop).not.toHaveBeenCalled();
    expect(dragPan.enabled).toBe(false);
    installer.dispose();
    expect(canvas.listeners.get("pointerdown")?.size).toBe(0);
    expect(container.listeners.get("touchmove")?.size).toBe(0);
  });

  it("cancels an active drag if its target mode changes", () => {
    const { canvas, dragPan, onDrop, installer, state, predictedSource } = setup({
      side: "historic"
    });
    canvas.dispatch("pointerdown", pointer(1, 2));
    canvas.dispatch("pointermove", pointer(15, 20));
    state.side = "modern";
    canvas.dispatch("pointermove", pointer(17, 22));
    canvas.dispatch("pointerup", pointer(17, 22));
    expect(onDrop).not.toHaveBeenCalled();
    expect(dragPan.enabled).toBe(true);
    expect(predictedSource.setData.mock.calls.at(-1)?.[0].features[0].geometry.coordinates).toEqual(
      [
        [1, 2],
        [1, 2]
      ]
    );
    installer.dispose();
  });

  it("restores state without committing if the map is disposed during a drag", () => {
    const { canvas, dragPan, onDrop, installer } = setup();
    canvas.dispatch("pointerdown", pointer(1, 2));
    canvas.dispatch("pointermove", pointer(12, 13));
    installer.dispose();
    canvas.dispatch("pointerup", pointer(12, 13));
    expect(onDrop).not.toHaveBeenCalled();
    expect(dragPan.enabled).toBe(true);
    expect(canvas.captured).toBeUndefined();
  });
});
