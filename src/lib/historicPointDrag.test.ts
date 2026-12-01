import { describe, expect, it } from "vitest";
import { historicPixelAfterDrag, releaseHistoricMarkerCapture } from "./historicPointDrag";
import { vi } from "vitest";

describe("historic marker drag", () => {
  it("converts screen movement using the actual zoomed image size and preserves grab offset", () => {
    const initial = { x: 1200, y: 500 };
    const image = { width: 4000, height: 3000 };
    expect(
      historicPixelAfterDrag(initial, { x: 20, y: -10 }, { width: 2000, height: 1500 }, image)
    ).toEqual({ x: 1240, y: 480 });
    expect(
      historicPixelAfterDrag(initial, { x: 20, y: -10 }, { width: 1000, height: 750 }, image)
    ).toEqual({ x: 1280, y: 460 });
  });

  it("rejects drops outside the source image and invalid dimensions", () => {
    const pixel = { x: 5, y: 10 };
    const image = { width: 4000, height: 3000 };
    expect(
      historicPixelAfterDrag(pixel, { x: -10, y: 0 }, { width: 1000, height: 750 }, image)
    ).toBeUndefined();
    expect(
      historicPixelAfterDrag(pixel, { x: 0, y: 0 }, { width: 0, height: 750 }, image)
    ).toBeUndefined();
    expect(
      historicPixelAfterDrag(pixel, { x: NaN, y: 0 }, { width: 1000, height: 750 }, image)
    ).toBeUndefined();
  });

  it("releases an active pointer capture on cancellation, without releasing absent capture", () => {
    const target = {
      hasPointerCapture: vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false),
      releasePointerCapture: vi.fn()
    };
    releaseHistoricMarkerCapture(target, 5);
    releaseHistoricMarkerCapture(target, 8);
    expect(target.releasePointerCapture).toHaveBeenCalledOnce();
    expect(target.releasePointerCapture).toHaveBeenCalledWith(5);
  });
});
