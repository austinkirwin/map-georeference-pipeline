import { afterEach, describe, expect, it, vi } from "vitest";
import type maplibregl from "maplibre-gl";
import { demoProject } from "../data/demoProject";
import { installModernPointDrag } from "./modernPointDrag";

type Listener = (event: never) => void;
class Target {
  listeners = new Map<string, Set<Listener>>();
  addEventListener(type: string, listener: Listener) {
    const existing = this.listeners.get(type) ?? new Set<Listener>();
    existing.add(listener);
    this.listeners.set(type, existing);
  }
  removeEventListener(type: string, listener: Listener) {
    this.listeners.get(type)?.delete(listener);
  }
  dispatch(type: string, event: object) {
    for (const listener of this.listeners.get(type) ?? []) listener(event as never);
  }
}
class Canvas extends Target {
  style = { cursor: "" };
  captured?: number;
  getBoundingClientRect() {
    return { left: 0, top: 0 };
  }
  setPointerCapture(id: number) {
    this.captured = id;
  }
  hasPointerCapture(id: number) {
    return this.captured === id;
  }
  releasePointerCapture() {
    this.captured = undefined;
  }
}
function pointer(x: number, y: number) {
  return {
    pointerId: 1,
    pointerType: "mouse",
    isPrimary: true,
    button: 0,
    clientX: x,
    clientY: y,
    preventDefault: vi.fn()
  };
}
function setup() {
  const win = new Target();
  vi.stubGlobal("window", win);
  const canvas = new Canvas();
  const container = new Target();
  const point = {
    ...demoProject.controlPoints[0],
    modernLocation: { longitude: 20, latitude: 30, crs: "EPSG:4326" }
  };
  const pan = {
    enabled: true,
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
    getCanvas: () => canvas,
    getCanvasContainer: () => container,
    getLayer: () => ({}),
    queryRenderedFeatures: vi.fn(() => [{ properties: { id: point.id } }]),
    project: ([x, y]: [number, number]) => ({ x, y }),
    unproject: ([x, y]: [number, number]) => ({ wrap: () => ({ lng: x, lat: y }) }),
    dragPan: pan,
    stop: vi.fn()
  };
  const state = { enabled: true };
  const select = vi.fn(),
    drop = vi.fn(),
    preview = vi.fn();
  const installer = installModernPointDrag({
    map: map as unknown as maplibregl.Map,
    isEnabled: () => state.enabled,
    getPoints: () => [point],
    getSelectedId: () => undefined,
    onSelect: select,
    onDrop: drop,
    onPreview: preview
  });
  return { canvas, win, point, map, state, pan, select, drop, preview, installer };
}
afterEach(() => vi.unstubAllGlobals());

describe("direct modern marker editing", () => {
  it("selects a point without creating a new location on a click", () => {
    const { canvas, point, select, drop, installer, pan } = setup();
    canvas.dispatch("pointerdown", pointer(20, 30));
    canvas.dispatch("pointerup", pointer(20, 30));
    expect(select).toHaveBeenCalledWith(point.id);
    expect(drop).not.toHaveBeenCalled();
    expect(installer.isMarkerAt([20, 30])).toBe(true);
    expect(pan.enabled).toBe(true);
    installer.dispose();
  });

  it("moves the selected marker on release while preserving the grip offset", () => {
    const { canvas, point, select, drop, preview, installer, pan } = setup();
    canvas.dispatch("pointerdown", pointer(22, 31));
    expect(pan.enabled).toBe(false);
    canvas.dispatch("pointermove", pointer(32, 41));
    expect(preview).toHaveBeenLastCalledWith(
      [{ ...point, modernLocation: { longitude: 30, latitude: 40, crs: "EPSG:4326" } }],
      point.id,
      point.id
    );
    canvas.dispatch("pointerup", pointer(32, 41));
    expect(select).toHaveBeenCalledWith(point.id);
    expect(drop).toHaveBeenCalledWith(point.id, { longitude: 30, latitude: 40, crs: "EPSG:4326" });
    expect(pan.enabled).toBe(true);
    installer.dispose();
  });

  it("leaves the point unchanged after cancellation and ignores blocked edits", () => {
    const { canvas, win, drop, state, installer, pan, map, select } = setup();
    canvas.dispatch("pointerdown", pointer(20, 30));
    canvas.dispatch("pointermove", pointer(40, 50));
    win.dispatch("keydown", { key: "Escape", preventDefault: vi.fn() });
    canvas.dispatch("pointerup", pointer(40, 50));
    expect(drop).not.toHaveBeenCalled();
    expect(pan.enabled).toBe(true);
    state.enabled = false;
    expect(installer.isMarkerAt([20, 30])).toBe(false);
    canvas.dispatch("pointerdown", pointer(20, 30));
    expect(select).toHaveBeenCalledTimes(1);
    state.enabled = true;
    map.queryRenderedFeatures.mockReturnValue([]);
    canvas.dispatch("pointerdown", pointer(80, 80));
    expect(select).toHaveBeenCalledTimes(1);
    installer.dispose();
  });

  it("can move an excluded marker that was made visible by selecting it", () => {
    const { canvas, point, drop, installer } = setup();
    point.enabled = false;
    canvas.dispatch("pointerdown", pointer(20, 30));
    canvas.dispatch("pointermove", pointer(25, 35));
    canvas.dispatch("pointerup", pointer(25, 35));
    expect(drop).toHaveBeenCalledWith(point.id, {
      longitude: 25,
      latitude: 35,
      crs: "EPSG:4326"
    });
    expect(point.enabled).toBe(false);
    installer.dispose();
  });
});
