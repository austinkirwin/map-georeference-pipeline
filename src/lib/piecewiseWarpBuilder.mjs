import { validatePiecewiseWarp, validateWarpPointProvenance } from "./piecewiseWarpValidation.mjs";

const RADIUS = 6378137;
const MAX_LATITUDE = 85.0511287798;

function project(location) {
  if (
    !location ||
    location.crs !== "EPSG:4326" ||
    !Number.isFinite(location.longitude) ||
    !Number.isFinite(location.latitude) ||
    Math.abs(location.longitude) > 180 ||
    Math.abs(location.latitude) > MAX_LATITUDE
  )
    throw new Error("Invalid fit-point coordinate.");
  const lon = (location.longitude * Math.PI) / 180;
  const lat = (location.latitude * Math.PI) / 180;
  return { x: RADIUS * lon, y: RADIUS * Math.log(Math.tan(Math.PI / 4 + lat / 2)) };
}

function affineBaseline(points, width, height) {
  // Centered normalized least squares is numerically stable for large projected coordinates.
  // Keep normalized source and projected coordinates distinct.
  const n = points.length;
  const source = points.map((point) => ({
    x: point.historicPixel.x / width,
    y: point.historicPixel.y / height
  }));
  const target = points.map((point) => project(point.modernLocation));
  const mean = (values) => values.reduce((sum, value) => sum + value, 0) / n;
  const sx = mean(source.map((p) => p.x));
  const sy = mean(source.map((p) => p.y));
  const tx = mean(target.map((p) => p.x));
  const ty = mean(target.map((p) => p.y));
  let xx = 0,
    xy = 0,
    yy = 0,
    xX = 0,
    yX = 0,
    xY = 0,
    yY = 0;
  for (let i = 0; i < n; i++) {
    const x = source[i].x - sx,
      y = source[i].y - sy;
    const X = target[i].x - tx,
      Y = target[i].y - ty;
    xx += x * x;
    xy += x * y;
    yy += y * y;
    xX += x * X;
    yX += y * X;
    xY += x * Y;
    yY += y * Y;
  }
  const determinant = xx * yy - xy * xy;
  if (!Number.isFinite(determinant) || determinant <= Math.max(1e-14, xx * yy * 1e-12))
    throw new Error("Fit landmarks must be non-collinear and well-conditioned.");
  const a = (xX * yy - yX * xy) / determinant;
  const b = (yX * xx - xX * xy) / determinant;
  const d = (xY * yy - yY * xy) / determinant;
  const e = (yY * xx - xY * xy) / determinant;
  return (pixel) => ({
    x: tx + a * (pixel.x / width - sx) + b * (pixel.y / height - sy),
    y: ty + d * (pixel.x / width - sx) + e * (pixel.y / height - sy)
  });
}

function cross(a, b, p) {
  return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
}

function onSegment(a, b, p, areaTolerance) {
  return (
    Math.abs(cross(a, b, p)) <= areaTolerance &&
    p.x >= Math.min(a.x, b.x) - 1e-8 &&
    p.x <= Math.max(a.x, b.x) + 1e-8 &&
    p.y >= Math.min(a.y, b.y) - 1e-8 &&
    p.y <= Math.max(a.y, b.y) + 1e-8
  );
}

function withinTriangle(a, b, c, p, tolerance) {
  const sides = [cross(a, b, p), cross(b, c, p), cross(c, a, p)];
  return sides.every((x) => x >= -tolerance) || sides.every((x) => x <= tolerance);
}

/** Build a deterministic mesh from verified fit points and affine image-corner anchors. */
export function buildPiecewiseWarp(points, width, height) {
  if (
    !Array.isArray(points) ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1
  )
    throw new Error("Invalid warp source or image dimensions.");
  const fits = points
    .filter((p) => p.role === "fit" && p.enabled === true)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (fits.length < 3 || fits.length > 252)
    throw new Error("A warp needs 3–252 enabled fit points.");
  const ids = new Set(),
    pixels = new Set();
  for (const point of fits) {
    if (
      typeof point.id !== "string" ||
      !point.id.trim() ||
      point.id.length > 256 ||
      ids.has(point.id) ||
      !point.historicPixel ||
      !Number.isFinite(point.historicPixel.x) ||
      !Number.isFinite(point.historicPixel.y) ||
      point.historicPixel.x < 0 ||
      point.historicPixel.x > width ||
      point.historicPixel.y < 0 ||
      point.historicPixel.y > height
    )
      throw new Error("Invalid or duplicate enabled fit point.");
    const pixel = `${point.historicPixel.x},${point.historicPixel.y}`;
    if (pixels.has(pixel)) throw new Error("Fit points must use distinct historic pixels.");
    ids.add(point.id);
    pixels.add(pixel);
  }
  const baseline = affineBaseline(fits, width, height);
  const corners = [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: height },
    { x: 0, y: height }
  ];
  const vertices = corners.map((historicPixel) => ({
    historicPixel,
    projected: baseline(historicPixel)
  }));
  let triangles = [
    [0, 1, 2],
    [0, 2, 3]
  ];
  const areaTolerance = width * height * 1e-12;
  for (const point of fits) {
    const pixel = point.historicPixel;
    const existing = vertices.findIndex(
      (v) => v.historicPixel.x === pixel.x && v.historicPixel.y === pixel.y
    );
    if (existing >= 0) {
      vertices[existing].projected = project(point.modernLocation);
      continue;
    }
    const next = vertices.length;
    vertices.push({ historicPixel: { ...pixel }, projected: project(point.modernLocation) });
    let splitEdge;
    for (const triangle of triangles) {
      for (const [a, b] of [
        [triangle[0], triangle[1]],
        [triangle[1], triangle[2]],
        [triangle[2], triangle[0]]
      ]) {
        if (onSegment(vertices[a].historicPixel, vertices[b].historicPixel, pixel, areaTolerance)) {
          splitEdge = [a, b];
          break;
        }
      }
      if (splitEdge) break;
    }
    if (splitEdge) {
      const [a, b] = splitEdge;
      triangles = triangles.flatMap((triangle) => {
        if (!triangle.includes(a) || !triangle.includes(b)) return [triangle];
        const opposite = triangle.find((id) => id !== a && id !== b);
        return [
          [a, next, opposite],
          [next, b, opposite]
        ];
      });
    } else {
      const index = triangles.findIndex((triangle) =>
        withinTriangle(...triangle.map((id) => vertices[id].historicPixel), pixel, areaTolerance)
      );
      if (index < 0) throw new Error("Fit point is outside the mesh.");
      const [a, b, c] = triangles[index];
      triangles.splice(index, 1, [a, b, next], [b, c, next], [c, a, next]);
    }
  }
  const warp = validatePiecewiseWarp(
    {
      method: "piecewise-affine",
      crs: "EPSG:3857",
      widthPx: width,
      heightPx: height,
      vertices,
      triangles,
      fitPointIds: fits.map((p) => p.id)
    },
    width,
    height
  );
  validateWarpPointProvenance(warp, points);
  return warp;
}
