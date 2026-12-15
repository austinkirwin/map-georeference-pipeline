import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { demoProject } from "../data/demoProject";
import { SelectedPointControls } from "./SelectedPointControls";

describe("selected landmark controls", () => {
  it("keeps an excluded check discoverable with its independent role and move alternatives", () => {
    const check = {
      ...demoProject.controlPoints.find((point) => point.role === "check")!,
      enabled: false
    };
    const html = renderToStaticMarkup(
      createElement(SelectedPointControls, {
        points: [check],
        selectedId: check.id,
        onToggle: vi.fn(),
        onMove: vi.fn(),
        onCancelMove: vi.fn()
      })
    );
    expect(html).toContain("Check 1");
    expect(html).toContain("(excluded)");
    expect(html).toContain("Include independent check");
    expect(html).toContain("Move historic by click");
    expect(html).toContain("Move modern by click");
    expect(html).not.toContain("<select");
  });
});
