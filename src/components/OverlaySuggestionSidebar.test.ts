import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { demoProject } from "../data/demoProject";
import { ModernMapPane } from "./ModernMapPane";

const props = {
  controlPoints: demoProject.controlPoints,
  onPick: () => {},
  showOverlay: true,
  overlayOpacity: 0.9,
  overlayStyle: "ink" as const,
  historicImageUrl: demoProject.historicMap.rawImageUrl,
  viewportAspectRatio: 1,
  historicWidth: demoProject.historicMap.widthPx,
  historicHeight: demoProject.historicMap.heightPx,
  suggestionEditingEnabled: true,
  suggestionPins: [
    { id: "one", historicPixel: { x: 10, y: 10 }, comment: "Check this crossing" },
    { id: "two", historicPixel: { x: 20, y: 20 }, comment: "Review <road>" }
  ]
};

describe("overlay suggestion sidebar", () => {
  it("lists each numbered comment as text only in overlay review", () => {
    const html = renderToStaticMarkup(createElement(ModernMapPane, props));
    expect(html).toContain('aria-label="Saved suggestions"');
    expect(html).toContain("Suggestion 1");
    expect(html).toContain("Check this crossing");
    expect(html).toContain("Suggestion 2");
    expect(html).toContain("Review &lt;road&gt;");
    expect(html).not.toContain("Review <road>");
    const sideBySide = renderToStaticMarkup(
      createElement(ModernMapPane, { ...props, showOverlay: false })
    );
    expect(sideBySide).not.toContain('aria-label="Saved suggestions"');
  });

  it("disables the saved list while another suggestion is being edited", () => {
    const html = renderToStaticMarkup(
      createElement(ModernMapPane, { ...props, editingSuggestion: props.suggestionPins[0] })
    );
    const buttons = html.match(/<button[^>]*class="overlay-suggestion-item"[^>]*>/g) ?? [];
    expect(buttons).toHaveLength(2);
    expect(buttons.every((button) => button.includes('disabled=""'))).toBe(true);
  });
});
