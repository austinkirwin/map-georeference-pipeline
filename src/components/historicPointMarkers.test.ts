import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { demoProject } from "../data/demoProject";
import { HistoricMapPane } from "./HistoricMapPane";

describe("historic point marker controls", () => {
  it("keeps excluded points selectable and labels the selected pair", () => {
    const [fit, , , , , check] = demoProject.controlPoints;
    const markup = renderToStaticMarkup(
      createElement(HistoricMapPane, {
        map: demoProject.historicMap,
        controlPoints: [fit, { ...check, enabled: false }],
        selectedPointId: check.id,
        interactionMode: "navigate",
        nextPointRole: "fit",
        suggestionPins: [],
        suggestionEditingEnabled: true,
        onEditingSuggestionChange: vi.fn(),
        onSaveSuggestion: vi.fn(),
        onDeleteSuggestion: vi.fn(),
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

  it("renders numbered suggestion pins and an editable location-bound note", () => {
    const pin = { id: "pin-1", historicPixel: { x: 150, y: 250 }, comment: "Check this road" };
    const markup = renderToStaticMarkup(
      createElement(HistoricMapPane, {
        map: demoProject.historicMap,
        controlPoints: [],
        interactionMode: "suggest",
        nextPointRole: "fit",
        suggestionPins: [pin],
        editingSuggestion: pin,
        suggestionEditingEnabled: true,
        onInteractionModeChange: vi.fn(),
        onPointRoleChange: vi.fn(),
        onClearPoints: vi.fn(),
        onPick: vi.fn(),
        onEditingSuggestionChange: vi.fn(),
        onSaveSuggestion: vi.fn(),
        onDeleteSuggestion: vi.fn()
      })
    );
    expect(markup).toContain('aria-label="Edit suggestion pin 1"');
    expect(markup).toContain("Check this road");
    expect(markup).toContain("Suggestion at this location");
    expect(markup).toContain("Delete");
  });
});
