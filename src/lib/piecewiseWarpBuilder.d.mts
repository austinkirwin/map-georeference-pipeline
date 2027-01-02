import type { PiecewiseWarp } from "./piecewiseWarpValidation.mjs";

export function buildPiecewiseWarp(
  points: ReadonlyArray<{
    id: string;
    role: "fit" | "check";
    enabled: boolean;
    historicPixel: { x: number; y: number };
    modernLocation: { longitude: number; latitude: number; crs: string };
  }>,
  width: number,
  height: number
): PiecewiseWarp;
