import { fromWebMercator } from "./georeference";
import type { HistoricOverlayCorners } from "./historicOverlay";

/** The renderer consumes a mesh only after the review validator has checked it. */
export interface RenderableWarp {
  widthPx: number;
  heightPx: number;
  vertices: Array<{ historicPixel: { x: number; y: number }; projected: { x: number; y: number } }>;
  triangles: Array<[number, number, number]>;
}

type XY = { x: number; y: number };

/** Canvas affine coefficients mapping a source triangle to its output triangle. */
export function triangleCanvasTransform(
  source: [XY, XY, XY],
  target: [XY, XY, XY]
): [number, number, number, number, number, number] {
  const [p, q, r] = source;
  const [u, v, w] = target;
  const determinant = (q.x - p.x) * (r.y - p.y) - (r.x - p.x) * (q.y - p.y);
  if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-12)
    throw new Error("Degenerate warp triangle.");
  const a = ((v.x - u.x) * (r.y - p.y) - (w.x - u.x) * (q.y - p.y)) / determinant;
  const c = ((w.x - u.x) * (q.x - p.x) - (v.x - u.x) * (r.x - p.x)) / determinant;
  const b = ((v.y - u.y) * (r.y - p.y) - (w.y - u.y) * (q.y - p.y)) / determinant;
  const d = ((w.y - u.y) * (q.x - p.x) - (v.y - u.y) * (r.x - p.x)) / determinant;
  return [a, b, c, d, u.x - a * p.x - c * p.y, u.y - b * p.x - d * p.y];
}

/** A rectangular Web Mercator canvas, with image corners in MapLibre order. */
export function warpOverlayLayout(warp: RenderableWarp, maxSide: number) {
  if (!Number.isFinite(maxSide) || maxSide < 1 || !warp.vertices.length)
    throw new Error("Invalid warp preview dimensions.");
  const xs = warp.vertices.map((vertex) => vertex.projected.x);
  const ys = warp.vertices.map((vertex) => vertex.projected.y);
  const minX = Math.min(...xs),
    maxX = Math.max(...xs),
    minY = Math.min(...ys),
    maxY = Math.max(...ys);
  if (![minX, maxX, minY, maxY].every(Number.isFinite) || maxX <= minX || maxY <= minY)
    throw new Error("Invalid warp extent.");
  const span = Math.max(maxX - minX, maxY - minY);
  const width = Math.max(1, Math.round((maxSide * (maxX - minX)) / span));
  const height = Math.max(1, Math.round((maxSide * (maxY - minY)) / span));
  const corners = [
    [minX, maxY],
    [maxX, maxY],
    [maxX, minY],
    [minX, minY]
  ].map(([x, y]) => {
    const { longitude, latitude } = fromWebMercator({ x, y });
    return [longitude, latitude] as [number, number];
  }) as HistoricOverlayCorners;
  if (
    corners.some(
      ([lon, lat]) =>
        !Number.isFinite(lon) ||
        !Number.isFinite(lat) ||
        Math.abs(lon) > 180 ||
        Math.abs(lat) > 85.0511287798
    ) ||
    corners[1][0] - corners[0][0] > 180
  )
    throw new Error("Warp extent is outside the supported map area.");
  return {
    width,
    height,
    corners,
    mapProjected: (p: XY): XY => ({
      x: ((p.x - minX) / (maxX - minX)) * width,
      y: ((maxY - p.y) / (maxY - minY)) * height
    })
  };
}

/** Draw each clipped source triangle into the projected preview canvas. */
export function drawWarpOverlay(
  context: CanvasRenderingContext2D,
  image: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  displayHeight: number,
  warp: RenderableWarp,
  layout: ReturnType<typeof warpOverlayLayout>
) {
  for (const indices of warp.triangles) {
    const vertices = indices.map((i) => warp.vertices[i]);
    const source = vertices.map(({ historicPixel }) => ({
      x: (historicPixel.x / warp.widthPx) * sourceWidth,
      y: (historicPixel.y / displayHeight) * sourceHeight
    })) as [XY, XY, XY];
    const target = vertices.map(({ projected }) => layout.mapProjected(projected)) as [XY, XY, XY];
    const matrix = triangleCanvasTransform(source, target);
    context.save();
    context.beginPath();
    context.moveTo(target[0].x, target[0].y);
    context.lineTo(target[1].x, target[1].y);
    context.lineTo(target[2].x, target[2].y);
    context.closePath();
    context.clip();
    context.setTransform(...matrix);
    context.drawImage(image, 0, 0);
    context.restore();
  }
}
