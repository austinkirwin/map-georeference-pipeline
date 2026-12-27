import { afterEach, describe, expect, it, vi } from "vitest";
import type maplibregl from "maplibre-gl";
import type { GroundControlPoint } from "../domain/types";
import type { AffineTransform } from "../lib/georeference";
import { analyzeGeoreference, applyAffineTransform, fromWebMercator } from "../lib/georeference";
import { moveControlPoint } from "../lib/controlPointMoves";
import { resolveComparisonPointDrop } from "../lib/comparisonPointDrop";
import { demoProject } from "../data/demoProject";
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

function setup(
  options: {
    side?: "historic" | "modern";
    panEnabled?: boolean;
    predicted?: [number, number];
    observed?: [number, number];
  } = {}
) {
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
    project: ([x, y]: [number, number]) => ({ x, y }),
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
    predicted: options.predicted ?? [1, 2],
    observed: options.observed ?? [1, 2],
    dxProjectedMeters: 0,
    dyProjectedMeters: 0,
    residualProjectedMeters: 0
  }));
  const onDrop = vi.fn();
  const onSelect = vi.fn();
  const state = { side: options.side ?? "modern", enabled: true };
  const installer = installComparisonDrag({
    map: map as unknown as maplibregl.Map,
    getSide: () => state.side,
    isEnabled: () => state.enabled,
    getTransform: () => transform,
    getPoints: () => points,
    getVectors: () => vectors,
    getSelectedId: () => "selected",
    onSelect,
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
    onSelect,
    installer,
    observedSource,
    predictedSource,
    state
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("comparison point dragging", () => {
  it("selects a point on click without changing its coordinates", () => {
    const { canvas, onDrop, onSelect, installer } = setup();
    canvas.dispatch("pointerdown", pointer(1, 2));
    canvas.dispatch("pointerup", pointer(1, 2));
    expect(onSelect).toHaveBeenCalledWith("selected");
    expect(onDrop).not.toHaveBeenCalled();
    installer.dispose();
  });
  it("moves the selected overlapping modern endpoint only after a real drag", () => {
    const { canvas, dragPan, map, transform, onDrop, installer, observedSource } = setup();
    canvas.dispatch("pointerdown", pointer(1, 2));
    expect(dragPan.enabled).toBe(false);
    expect(map.queryRenderedFeatures).toHaveBeenCalledWith(
      [
        [-3, -2],
        [5, 6]
      ],
      { layers: ["control-points"] }
    );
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

  it("drags the hollow historic marker even when the modern overlap preference is selected", () => {
    const { canvas, dragPan, onDrop, installer, predictedSource, transform } = setup({
      side: "modern",
      predicted: [30, 30],
      observed: [70, 30]
    });
    canvas.dispatch("pointerdown", pointer(47, 30));
    canvas.dispatch("pointermove", pointer(54, 38));
    const line = predictedSource.setData.mock.calls
      .at(-1)?.[0]
      .features.find(
        (feature: { properties: { id: string }; geometry: { type: string } }) =>
          feature.properties.id === "selected" && feature.geometry.type === "LineString"
      );
    expect(line.geometry.coordinates).toEqual([
      [54, 38],
      [70, 30]
    ]);
    expect(line.properties.moving).toBe(true);
    canvas.dispatch("pointerup", pointer(54, 38));
    expect(onDrop).toHaveBeenCalledOnce();
    expect(onDrop).toHaveBeenCalledWith(
      "selected",
      "historic",
      { longitude: 54, latitude: 38, crs: "EPSG:4326" },
      transform
    );
    expect(dragPan.enabled).toBe(true);
    installer.dispose();
  });

  it("drags the solid modern marker even when the historic overlap preference is selected", () => {
    const { canvas, onDrop, installer, transform, observedSource } = setup({
      side: "historic",
      predicted: [30, 30],
      observed: [70, 30]
    });
    canvas.dispatch("pointerdown", pointer(70, 30));
    canvas.dispatch("pointermove", pointer(76, 35));
    const highlighted = observedSource.setData.mock.calls
      .at(-1)?.[0]
      .features.find(
        (feature: { properties: { id: string } }) => feature.properties.id === "selected"
      );
    expect(highlighted.properties.moving).toBe(true);
    canvas.dispatch("pointerup", pointer(76, 35));
    expect(onDrop).toHaveBeenCalledOnce();
    expect(onDrop).toHaveBeenCalledWith(
      "selected",
      "modern",
      { longitude: 76, latitude: 35, crs: "EPSG:4326" },
      transform
    );
    installer.dispose();
  });

  it.each(["historic", "modern"] as const)(
    "uses the %s preference when the marker hit scores tie",
    (side) => {
      const { canvas, onDrop, installer } = setup({
        side,
        predicted: [30, 30],
        observed: [30, 30]
      });
      // The selected ring stroke and solid marker edge are equally close here.
      canvas.dispatch("pointerdown", pointer(44.5, 30));
      canvas.dispatch("pointermove", pointer(50, 35));
      canvas.dispatch("pointerup", pointer(50, 35));
      expect(onDrop).toHaveBeenCalledOnce();
      expect(onDrop.mock.calls[0][1]).toBe(side);
      installer.dispose();
    }
  );

  it("does not commit a click or an Escape-cancelled historic drag and restores the preview", () => {
    const { canvas, fakeWindow, dragPan, map, onDrop, installer, predictedSource } = setup({
      side: "modern",
      predicted: [30, 30],
      observed: [70, 30]
    });
    canvas.dispatch("pointerdown", pointer(47, 30));
    expect(map.queryRenderedFeatures).toHaveBeenCalledWith(
      [
        [43, 26],
        [51, 34]
      ],
      { layers: ["point-comparison-predicted"] }
    );
    canvas.dispatch("pointerup", pointer(48, 31));
    expect(onDrop).not.toHaveBeenCalled();
    canvas.dispatch("pointerdown", pointer(47, 30));
    canvas.dispatch("pointermove", pointer(60, 40));
    fakeWindow.dispatch("keydown", { key: "Escape", preventDefault: vi.fn() });
    expect(onDrop).not.toHaveBeenCalled();
    expect(dragPan.enabled).toBe(true);
    const last = predictedSource.setData.mock.calls.at(-1)?.[0];
    expect(last.features[0].geometry.coordinates).toEqual([
      [30, 30],
      [70, 30]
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

describe("retesting a historic point move", () => {
  it.each(["fit", "check"] as const)(
    "recalculates results while preserving the %s point's role and modern pick",
    (role) => {
      const points = demoProject.controlPoints;
      const point = points.find((candidate) => candidate.role === role)!;
      const before = analyzeGeoreference(points, 4000, 3000);
      if (!before.transform) throw new Error("Expected a valid starting fit");
      const newPixel = { x: point.historicPixel.x + 100, y: point.historicPixel.y + 50 };
      const drop = resolveComparisonPointDrop({
        points,
        id: point.id,
        side: "historic",
        location: fromWebMercator(applyAffineTransform(before.transform, newPixel)),
        currentTransform: before.transform,
        transformAtStart: before.transform,
        width: 4000,
        height: 3000,
        blocked: false
      });
      if (!drop.ok) throw new Error(`Expected valid drop, got ${drop.reason}`);
      const updated = moveControlPoint(points, point.id, drop.move);
      const moved = updated.find((candidate) => candidate.id === point.id)!;
      expect(moved.role).toBe(role);
      expect(moved.modernLocation).toEqual(point.modernLocation);
      expect(moved.historicPixel.x).toBeCloseTo(newPixel.x, 5);
      expect(moved.historicPixel.y).toBeCloseTo(newPixel.y, 5);
      const after = analyzeGeoreference(updated, 4000, 3000);
      expect(after.transform).toBeDefined();
      expect(after.residualMetersByPointId[point.id]).not.toBeCloseTo(
        before.residualMetersByPointId[point.id],
        4
      );
      if (role === "fit") {
        expect(after.transform).not.toEqual(before.transform);
      } else {
        expect(after.transform).toEqual(before.transform);
      }
    }
  );
});
