import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { demoProject } from "../data/demoProject";
import { HistoricMapPane } from "./HistoricMapPane";

describe("historic point marker controls", () => {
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
});
