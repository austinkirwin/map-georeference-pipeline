export interface PiecewiseWarpVertex {
  historicPixel: { x: number; y: number };
  projected: { x: number; y: number };
}

export interface PiecewiseWarp {
  method: "piecewise-affine";
  crs: "EPSG:3857";
  widthPx: number;
  heightPx: number;
  vertices: PiecewiseWarpVertex[];
  triangles: [number, number, number][];
  fitPointIds: string[];
}

/** Reject malformed, incomplete, overlapping, degenerate, or folded meshes. */
export function validatePiecewiseWarp(value: unknown, width: number, height: number): PiecewiseWarp;

export function validateWarpPointProvenance(
  warp: PiecewiseWarp,
  points: ReadonlyArray<{
    id: string;
    role: "fit" | "check";
    enabled: boolean;
    historicPixel: { x: number; y: number };
    modernLocation: { longitude: number; latitude: number; crs: string };
  }>
): void;
