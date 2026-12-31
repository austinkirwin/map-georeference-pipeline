import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { demoProject } from "../data/demoProject";
import { ModernMapPane, suggestionLinkGeoJson } from "./ModernMapPane";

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
  it("keeps map toolbar controls available in both overlay and side-by-side modes", () => {
    const mapOverlayToolbar = createElement(
      "span",
      { "data-testid": "map-view-controls" },
      "Views"
    );
    for (const showOverlay of [true, false]) {
      const html = renderToStaticMarkup(
        createElement(ModernMapPane, { ...props, showOverlay, mapOverlayToolbar })
      );
      const stage = html.indexOf('class="modern-map-stage"');
      const toolbar = html.indexOf('class="overlay-pin-toolbar"', stage);
      const views = html.indexOf('data-testid="map-view-controls"', toolbar);
      const footer = html.indexOf('class="pane-footer"', stage);
      expect(stage).toBeGreaterThanOrEqual(0);
      expect(toolbar).toBeGreaterThan(stage);
      expect(views).toBeGreaterThan(toolbar);
      expect(footer).toBeGreaterThan(views);
      expect(html.includes('aria-label="Place suggestion pins"')).toBe(showOverlay);
    }
  });

  it("shows reciprocal connections and separate accessible controls to connect or unlink", () => {
    const pins = [
      { ...props.suggestionPins[0], linkedPinIds: ["two"] },
      { ...props.suggestionPins[1], linkedPinIds: ["one"] },
      { id: "three", historicPixel: { x: 40, y: 50 }, comment: "Review bridge" }
    ];
    const html = renderToStaticMarkup(
      createElement(ModernMapPane, {
        ...props,
        suggestionPins: pins,
        onSetSuggestionLink: () => {}
      })
    );
    expect(html).toContain('aria-label="Connect suggestion 1 to another suggestion"');
    expect(html).toContain('aria-label="Disconnect suggestion 1 from suggestion 2"');
    expect(html).toContain('aria-label="Disconnect suggestion 2 from suggestion 1"');
    expect(html).toContain("Connected to 2");
    expect(html).toContain("Connected to 1");
    expect(html).toContain("Suggestion 3");
    const buttons = html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? [];
    expect(buttons.every((button) => !button.includes("<select"))).toBe(true);
  });

  it("projects each reciprocal connection once and responds to transform changes", () => {
    const pins = [
      { ...props.suggestionPins[0], linkedPinIds: ["two"] },
      { ...props.suggestionPins[1], linkedPinIds: ["one"] }
    ];
    const transform = {
      parameters: [100, 0, 0, 0, 100, 0] as [number, number, number, number, number, number]
    };
    const data = suggestionLinkGeoJson(pins, transform);
    expect(data.features).toHaveLength(1);
    expect(data.features[0].geometry.coordinates).toHaveLength(2);
    expect(suggestionLinkGeoJson(pins, undefined).features).toHaveLength(0);
    expect(
      suggestionLinkGeoJson(
        [{ ...pins[0], linkedPinIds: ["two"] }, props.suggestionPins[1]],
        transform
      ).features
    ).toHaveLength(0);
    expect(
      suggestionLinkGeoJson(pins, { parameters: [200, 0, 0, 0, 100, 0] }).features[0].geometry
        .coordinates
    ).not.toEqual(data.features[0].geometry.coordinates);
  });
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

  it("labels map-wide and legacy area suggestions in the sidebar", () => {
    const html = renderToStaticMarkup(
      createElement(ModernMapPane, {
        ...props,
        suggestionPins: [{ ...props.suggestionPins[0], scope: "map" }, props.suggestionPins[1]]
      })
    );
    expect(html).toContain("Suggestion 1 · Entire map");
    expect(html).toContain("Suggestion 2 · Small area");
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
