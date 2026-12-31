import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { demoProject } from "../data/demoProject";
import { HistoricMapPane, historicCanvasMaxWidthVh, viewportAnchor } from "./HistoricMapPane";

describe("historic point marker controls", () => {
  it("marks selected historic findings on the scan without inventing a location for map-wide findings", () => {
    const props = {
      map: demoProject.historicMap,
      controlPoints: demoProject.controlPoints,
      interactionMode: "navigate" as const,
      nextPointRole: "fit" as const,
      onInteractionModeChange: vi.fn(),
      onPointRoleChange: vi.fn(),
      onClearPoints: vi.fn(),
      onPick: vi.fn()
    };
    const finding = {
      id: "one",
      text: "Review location",
      target: { kind: "pixel" as const, historicPixel: { x: 100, y: 200 } }
    };
    const html = renderToStaticMarkup(
      createElement(HistoricMapPane, {
        ...props,
        findingFocus: { finding, sequence: 1 }
      })
    );
    expect(html).toContain('aria-label="Selected AI finding"');
    const reviewer = renderToStaticMarkup(
      createElement(HistoricMapPane, {
        ...props,
        findingFocus: { finding, sequence: 1 },
        findingFocusIsReviewer: true
      })
    );
    expect(reviewer).toContain('aria-label="Selected reviewer pin"');
    const mapWide = renderToStaticMarkup(
      createElement(HistoricMapPane, {
        ...props,
        findingFocus: { finding: { ...finding, target: { kind: "map" as const } }, sequence: 2 }
      })
    );
    expect(mapWide).not.toContain('aria-label="Selected AI finding"');
  });
  it("fits the full historic scan to the viewport before and after rotation while allowing zoom", () => {
    // A 1000 × 2000 scan at a 60vh stage height occupies at most 30vh in width.
    expect(historicCanvasMaxWidthVh(1000, 2000, 0, 1)).toBe(30);
    expect(historicCanvasMaxWidthVh(1000, 2000, 90, 1)).toBe(120);
    expect(historicCanvasMaxWidthVh(1000, 2000, 90, 2)).toBe(240);
    expect(historicCanvasMaxWidthVh(1000, 2000, 180, 1)).toBe(30);
  });
  it("anchors zoom to the fitted scan even when the stage has empty space", () => {
    const stage = {
      scrollLeft: 0,
      scrollTop: 0,
      scrollWidth: 800,
      scrollHeight: 600,
      firstElementChild: { offsetLeft: 0, offsetTop: 0, offsetWidth: 400, offsetHeight: 600 }
    } as unknown as HTMLDivElement;
    expect(viewportAnchor(stage, 200, 300)).toEqual({
      x: 0.5,
      y: 0.5,
      viewportX: 200,
      viewportY: 300
    });
  });
  it("offers pair removal for fit and excluded check markers when remove mode is selected", () => {
    const [fit, , , , , check] = demoProject.controlPoints;
    const markup = renderToStaticMarkup(
      createElement(HistoricMapPane, {
        map: demoProject.historicMap,
        controlPoints: [fit, { ...check, enabled: false }],
        interactionMode: "place",
        nextPointRole: "fit",
        removePointMode: true,
        removePointAvailable: true,
        pointDragEnabled: false,
        onRemovePoint: vi.fn(),
        onRemovePointModeChange: vi.fn(),
        onInteractionModeChange: vi.fn(),
        onPointRoleChange: vi.fn(),
        onClearPoints: vi.fn(),
        onPick: vi.fn()
      })
    );
    expect(markup).toContain('aria-label="Remove a point pair"');
    expect(markup).toContain("Cancel remove");
    expect(markup).toContain(
      `Fit 1: ${fit.label.replaceAll("&", "&amp;")}. Select to remove both points.`
    );
    expect(markup).toContain(`Check 1: ${check.label}, excluded. Select to remove both points.`);
    expect(markup).toContain("Remove mode: click a numbered landmark");
  });

  it("keeps excluded points selectable and labels the selected pair", () => {
    const [fit, , , , , check] = demoProject.controlPoints;
    const markup = renderToStaticMarkup(
      createElement(HistoricMapPane, {
        map: demoProject.historicMap,
        controlPoints: [fit, { ...check, enabled: false }],
        selectedPointId: check.id,
        interactionMode: "navigate",
        nextPointRole: "fit",
        onInteractionModeChange: vi.fn(),
        onPointRoleChange: vi.fn(),
        onClearPoints: vi.fn(),
        onPick: vi.fn(),
        onMovePoint: vi.fn(),
        onSelectPoint: vi.fn()
      })
    );
    expect(markup).toContain("point-marker check is-selected is-excluded");
    expect(markup).toContain(`Check 1: ${check.label}, excluded`);
    expect(markup).toContain('aria-pressed="true"');
  });

  it("places markers using original pixels within a top-aligned review region", () => {
    const point = {
      ...demoProject.controlPoints[0],
      historicPixel: { x: 200, y: 300 }
    };
    const outside = {
      ...demoProject.controlPoints[1],
      historicPixel: { x: 200, y: 1500 }
    };
    const markup = renderToStaticMarkup(
      createElement(HistoricMapPane, {
        map: {
          ...demoProject.historicMap,
          widthPx: 1000,
          heightPx: 2000,
          reviewDisplayHeightPx: 1000
        },
        controlPoints: [point, outside],
        interactionMode: "place",
        nextPointRole: "fit",
        onInteractionModeChange: vi.fn(),
        onPointRoleChange: vi.fn(),
        onClearPoints: vi.fn(),
        onPick: vi.fn()
      })
    );
    expect(markup).toContain("left:20%");
    expect(markup).toContain("top:30%");
    expect(markup).toContain("Showing the upper review panel");
    expect(markup).not.toContain(outside.label);
  });
});
