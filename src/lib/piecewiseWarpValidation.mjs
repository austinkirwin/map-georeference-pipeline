// A dependency-free validator shared by the Page and the Node review publisher.
// All geometry is checked before it can be rendered or used for measurements.
const EPS = 1e-10;
const MAX_MERCATOR = 20037509;
const MAX_VERTICES = 256;
const MAX_TRIANGLES = 512;

function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value, keys) {
  return (
    object(value) && Object.keys(value).length === keys.length && keys.every((key) => key in value)
  );
}

function finitePoint(value) {
  return exactKeys(value, ["x", "y"]) && Number.isFinite(value.x) && Number.isFinite(value.y);
}

function cross(a, b, c) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function sign(value) {
  return value > EPS ? 1 : value < -EPS ? -1 : 0;
}

function between(a, b, p) {
  return (
    p.x >= Math.min(a.x, b.x) - EPS &&
    p.x <= Math.max(a.x, b.x) + EPS &&
    p.y >= Math.min(a.y, b.y) - EPS &&
    p.y <= Math.max(a.y, b.y) + EPS
  );
}

function edgeKey(a, b) {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

function pointInTriangle(point, a, b, c) {
  const signs = [sign(cross(a, b, point)), sign(cross(b, c, point)), sign(cross(c, a, point))];
  return signs.every((s) => s === 1) || signs.every((s) => s === -1);
}

function invalidIntersection(a, b, c, d, shared) {
  const s1 = sign(cross(a, b, c));
  const s2 = sign(cross(a, b, d));
  const s3 = sign(cross(c, d, a));
  const s4 = sign(cross(c, d, b));
  if (s1 * s2 < 0 && s3 * s4 < 0) return true;
  // Coincident endpoints of distinct edges are only allowed when they are the same vertex.
  if (
    !shared &&
    ((!s1 && between(a, b, c)) ||
      (!s2 && between(a, b, d)) ||
      (!s3 && between(c, d, a)) ||
      (!s4 && between(c, d, b)))
  )
    return true;
  // With one shared vertex, overlapping collinear edges are not allowed.
  if (shared && !s1 && !s2 && !s3 && !s4) {
    const overlapX =
      Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x)) -
      Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x));
    const overlapY =
      Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y)) -
      Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y));
    return Math.max(overlapX, overlapY) > EPS;
  }
  return false;
}

function normalized(points) {
  const minX = Math.min(...points.map((p) => p.x));
  const maxX = Math.max(...points.map((p) => p.x));
  const minY = Math.min(...points.map((p) => p.y));
  const maxY = Math.max(...points.map((p) => p.y));
  if (maxX - minX <= 1e-9 || maxY - minY <= 1e-9) throw new Error("Degenerate warp extent.");
  return points.map((p) => ({ x: (p.x - minX) / (maxX - minX), y: (p.y - minY) / (maxY - minY) }));
}

function checkNoOverlap(points, triangles, edges) {
  for (let i = 0; i < edges.length; i++) {
    const [a, b] = edges[i];
    for (let j = i + 1; j < edges.length; j++) {
      const [c, d] = edges[j];
      const shared = a === c || a === d || b === c || b === d;
      if (invalidIntersection(points[a], points[b], points[c], points[d], shared))
        throw new Error("Warp edges overlap or cross.");
    }
  }
  for (let i = 0; i < triangles.length; i++) {
    for (let j = i + 1; j < triangles.length; j++) {
      const first = triangles[i];
      const second = triangles[j];
      for (const index of first) {
        if (
          !second.includes(index) &&
          pointInTriangle(points[index], ...second.map((n) => points[n]))
        )
          throw new Error("Warp triangles overlap.");
      }
      for (const index of second) {
        if (
          !first.includes(index) &&
          pointInTriangle(points[index], ...first.map((n) => points[n]))
        )
          throw new Error("Warp triangles overlap.");
      }
    }
  }
}

/** Validate a complete, non-folded piecewise affine draft against the source image. */
export function validatePiecewiseWarp(value, width, height) {
  if (
    !exactKeys(value, [
      "method",
      "crs",
      "widthPx",
      "heightPx",
      "vertices",
      "triangles",
      "fitPointIds"
    ]) ||
    value.method !== "piecewise-affine" ||
    value.crs !== "EPSG:3857" ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    value.widthPx !== width ||
    value.heightPx !== height ||
    !Array.isArray(value.vertices) ||
    value.vertices.length < 4 ||
    value.vertices.length > MAX_VERTICES ||
    !Array.isArray(value.triangles) ||
    value.triangles.length < 2 ||
    value.triangles.length > MAX_TRIANGLES ||
    !Array.isArray(value.fitPointIds) ||
    value.fitPointIds.length < 3 ||
    value.fitPointIds.length > MAX_VERTICES ||
    value.fitPointIds.some((id) => typeof id !== "string" || !id.trim() || id.length > 256) ||
    new Set(value.fitPointIds).size !== value.fitPointIds.length
  )
    throw new Error("Invalid piecewise warp schema.");
  const vertices = value.vertices.map((vertex) => {
    if (
      !exactKeys(vertex, ["historicPixel", "projected"]) ||
      !finitePoint(vertex.historicPixel) ||
      !finitePoint(vertex.projected) ||
      vertex.historicPixel.x < 0 ||
      vertex.historicPixel.x > width ||
      vertex.historicPixel.y < 0 ||
      vertex.historicPixel.y > height ||
      Math.abs(vertex.projected.x) > MAX_MERCATOR ||
      Math.abs(vertex.projected.y) > MAX_MERCATOR
    )
      throw new Error("Invalid piecewise warp vertex.");
    return { historicPixel: { ...vertex.historicPixel }, projected: { ...vertex.projected } };
  });
  for (const key of ["historicPixel", "projected"]) {
    const identities = vertices.map((vertex) => `${vertex[key].x},${vertex[key].y}`);
    if (new Set(identities).size !== identities.length) throw new Error("Duplicate warp vertex.");
  }
  const edges = new Map();
  const used = new Set();
  const unique = new Set();
  let area = 0;
  let orientation;
  const source = vertices.map((v) => ({
    x: v.historicPixel.x / width,
    y: v.historicPixel.y / height
  }));
  const target = normalized(vertices.map((v) => v.projected));
  const triangles = value.triangles.map((triangle) => {
    if (
      !Array.isArray(triangle) ||
      triangle.length !== 3 ||
      triangle.some((id) => !Number.isSafeInteger(id) || id < 0 || id >= vertices.length) ||
      new Set(triangle).size !== 3
    )
      throw new Error("Invalid warp triangle.");
    const key = [...triangle].sort((a, b) => a - b).join(":");
    if (unique.has(key)) throw new Error("Duplicate warp triangle.");
    unique.add(key);
    triangle.forEach((id) => used.add(id));
    const sourceArea = cross(...triangle.map((id) => source[id]));
    const targetArea = cross(...triangle.map((id) => target[id]));
    if (!sign(sourceArea) || !sign(targetArea)) throw new Error("Degenerate warp triangle.");
    const direction = sign(sourceArea) * sign(targetArea);
    if (orientation !== undefined && orientation !== direction)
      throw new Error("Folded warp triangle.");
    orientation = direction;
    area += Math.abs(sourceArea) / 2;
    for (const [a, b] of [
      [triangle[0], triangle[1]],
      [triangle[1], triangle[2]],
      [triangle[2], triangle[0]]
    ]) {
      const edge = edgeKey(a, b);
      const entry = edges.get(edge) ?? { a, b, count: 0 };
      if (++entry.count > 2) throw new Error("Non-manifold warp edge.");
      edges.set(edge, entry);
    }
    return [...triangle];
  });
  if (used.size !== vertices.length || Math.abs(area - 1) > 1e-8)
    throw new Error("Warp must cover the entire image exactly.");
  for (const edge of edges.values()) {
    if (edge.count !== 1) continue;
    const a = source[edge.a];
    const b = source[edge.b];
    if (
      !["x", "y"].some(
        (axis) =>
          (Math.abs(a[axis]) <= EPS && Math.abs(b[axis]) <= EPS) ||
          (Math.abs(a[axis] - 1) <= EPS && Math.abs(b[axis] - 1) <= EPS)
      )
    )
      throw new Error("Warp contains a gap or internal boundary.");
  }
  const edgeList = [...edges.values()].map(({ a, b }) => [a, b]);
  checkNoOverlap(source, triangles, edgeList);
  checkNoOverlap(target, triangles, edgeList);
  return {
    method: value.method,
    crs: value.crs,
    widthPx: width,
    heightPx: height,
    vertices,
    triangles,
    fitPointIds: [...value.fitPointIds]
  };
}

/** Bind the mesh to enabled source fit points; independent checks must not be anchors. */
export function validateWarpPointProvenance(warp, points) {
  if (!Array.isArray(points) || points.length > 2000)
    throw new Error("Invalid warp source points.");
  const ids = new Set();
  for (const point of points) {
    if (
      !object(point) ||
      typeof point.id !== "string" ||
      ids.has(point.id) ||
      (point.role !== "fit" && point.role !== "check") ||
      typeof point.enabled !== "boolean" ||
      !finitePoint(point.historicPixel) ||
      !object(point.modernLocation) ||
      !Number.isFinite(point.modernLocation.longitude) ||
      !Number.isFinite(point.modernLocation.latitude) ||
      Math.abs(point.modernLocation.longitude) > 180 ||
      Math.abs(point.modernLocation.latitude) > 85.0511287798 ||
      point.modernLocation.crs !== "EPSG:4326"
    )
      throw new Error("Invalid warp source point.");
    ids.add(point.id);
  }
  const samePixel = (a, b) => Math.abs(a.x - b.x) <= 1e-7 && Math.abs(a.y - b.y) <= 1e-7;
  const radius = 6378137;
  for (const id of warp.fitPointIds) {
    const point = points.find((item) => item.id === id);
    if (!point || point.role !== "fit" || !point.enabled)
      throw new Error("Warp fit point is missing, disabled, or not a fit point.");
    const lon = (point.modernLocation.longitude * Math.PI) / 180;
    const lat = (point.modernLocation.latitude * Math.PI) / 180;
    const projected = { x: radius * lon, y: radius * Math.log(Math.tan(Math.PI / 4 + lat / 2)) };
    if (
      !warp.vertices.some(
        (vertex) =>
          samePixel(vertex.historicPixel, point.historicPixel) &&
          Math.hypot(vertex.projected.x - projected.x, vertex.projected.y - projected.y) <= 0.02
      )
    )
      throw new Error("Warp fit point does not match its vertex.");
  }
  for (const point of points) {
    if (
      point.role === "check" &&
      warp.vertices.some((vertex) => samePixel(vertex.historicPixel, point.historicPixel))
    )
      throw new Error("Independent check point cannot be a warp vertex.");
  }
  const fitPoints = points.filter((point) => warp.fitPointIds.includes(point.id));
  const first = fitPoints[0].historicPixel;
  const farthest = fitPoints.reduce((best, point) =>
    Math.hypot(point.historicPixel.x - first.x, point.historicPixel.y - first.y) >
    Math.hypot(best.historicPixel.x - first.x, best.historicPixel.y - first.y)
      ? point
      : best
  ).historicPixel;
  const spread = Math.max(
    ...fitPoints.map((point) => Math.abs(cross(first, farthest, point.historicPixel)))
  );
  if (spread <= warp.widthPx * warp.heightPx * 1e-10)
    throw new Error("Warp fit points must include non-collinear landmarks.");
  for (const vertex of warp.vertices) {
    const { x, y } = vertex.historicPixel;
    const onBoundary = x === 0 || x === warp.widthPx || y === 0 || y === warp.heightPx;
    if (
      !onBoundary &&
      !fitPoints.some((point) => samePixel(point.historicPixel, vertex.historicPixel))
    )
      throw new Error("Interior warp vertices must be declared enabled fit points.");
  }
}
