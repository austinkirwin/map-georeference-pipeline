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
