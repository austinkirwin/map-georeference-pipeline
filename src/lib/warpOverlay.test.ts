import { describe, expect, it, vi } from "vitest";
import { drawWarpOverlay, triangleCanvasTransform, warpOverlayLayout } from "./warpOverlay";

const mesh = {
  widthPx: 100,
  heightPx: 100,
  vertices: [
    { historicPixel: { x: 0, y: 0 }, projected: { x: 0, y: 1000 } },
    { historicPixel: { x: 100, y: 0 }, projected: { x: 1000, y: 1000 } },
    { historicPixel: { x: 100, y: 100 }, projected: { x: 1000, y: 0 } },
    { historicPixel: { x: 0, y: 100 }, projected: { x: 0, y: 0 } }
  ],
  triangles: [
    [0, 1, 2],
    [0, 2, 3]
  ] as Array<[number, number, number]>
};

describe("local warp preview rendering", () => {
  it("maps each source vertex to the correct projected canvas vertex", () => {
    const source = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 0, y: 100 }
    ] as const;
    const target = [
      { x: 10, y: 20 },
      { x: 110, y: 30 },
      { x: 20, y: 220 }
    ] as const;
    const [a, b, c, d, e, f] = triangleCanvasTransform([...source], [...target]);
    for (let i = 0; i < 3; i++) {
      expect(a * source[i].x + c * source[i].y + e).toBeCloseTo(target[i].x);
      expect(b * source[i].x + d * source[i].y + f).toBeCloseTo(target[i].y);
    }
    expect(() => triangleCanvasTransform([source[0], source[0], source[1]], [...target])).toThrow();
  });

  it("renders each mesh triangle using a bounded projected preview", () => {
    const layout = warpOverlayLayout(mesh, 1000);
    expect(layout.width).toBe(1000);
    expect(layout.height).toBe(1000);
    expect(layout.mapProjected(mesh.vertices[0].projected)).toEqual({ x: 0, y: 0 });
    expect(layout.mapProjected(mesh.vertices[2].projected)).toEqual({ x: 1000, y: 1000 });
    const context = {
      save: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      clip: vi.fn(),
      setTransform: vi.fn(),
      drawImage: vi.fn(),
      restore: vi.fn()
    } as unknown as CanvasRenderingContext2D;
    drawWarpOverlay(context, {} as CanvasImageSource, 100, 100, 100, mesh, layout);
    expect(context.clip).toHaveBeenCalledTimes(2);
    expect(context.drawImage).toHaveBeenCalledTimes(2);
    expect(context.restore).toHaveBeenCalledTimes(2);
  });
});
