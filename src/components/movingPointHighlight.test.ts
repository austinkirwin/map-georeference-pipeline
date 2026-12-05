import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { demoProject } from "../data/demoProject";
import { ControlPointTable } from "./ControlPointTable";
import { HistoricMapPane } from "./HistoricMapPane";

describe("point move highlighting", () => {
  it("shows the selected point on the historic map even when it is excluded from the fit", () => {
    const point = { ...demoProject.controlPoints[0], enabled: false };
    const markup = renderToStaticMarkup(
      createElement(HistoricMapPane, {
        map: demoProject.historicMap,
        controlPoints: [point],
        movingPointId: point.id,
        interactionMode: "place",
        nextPointRole: "fit",
        suggestionPins: [],
        suggestionEditingEnabled: true,
        onEditingSuggestionChange: vi.fn(),
        onSaveSuggestion: vi.fn(),
        onDeleteSuggestion: vi.fn(),
        onInteractionModeChange: vi.fn(),
        onPointRoleChange: vi.fn(),
        onClearPoints: vi.fn(),
        onPick: vi.fn()
      })
    );
    expect(markup).toContain("point-marker fit is-moving is-excluded");
    expect(markup).toContain("(moving) (excluded)");
  });

  it("identifies the moving row and exposes separate role-based numbers", () => {
    const [fit, , , , , check] = demoProject.controlPoints;
    const markup = renderToStaticMarkup(
      createElement(ControlPointTable, {
        controlPoints: [fit, check],
        movingPoint: { id: check.id, side: "modern" },
        residualMetersByPointId: {},
        onToggle: vi.fn(),
        onMovePoint: vi.fn(),
        onCancelMove: vi.fn()
      })
    );
    expect(markup).toContain('<tr class="is-moving">');
    expect(markup).toContain('role-pill fit">fit 1');
    expect(markup).toContain('role-pill check">check 1');
    expect(markup).toContain("Moving " + check.label);
  });
});
