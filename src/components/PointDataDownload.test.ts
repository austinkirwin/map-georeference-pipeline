import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { demoProject } from "../data/demoProject";
import { analyzeGeoreference } from "../lib/georeference";
import { PointDataDownload } from "./PointDataDownload";

describe("sharing a review with an open pin editor", () => {
  it("prevents downloads and copies until the suggestion is saved or cancelled", () => {
    const controlPoints = demoProject.controlPoints;
    const html = renderToStaticMarkup(
      createElement(PointDataDownload, {
        project: demoProject,
        controlPoints,
        analysis: analyzeGeoreference(controlPoints, 4000, 3000),
        suggestionPins: [],
        hasPendingSuggestion: true
      })
    );
    expect(html).toContain("Save or cancel the open map suggestion");
    const buttons = html.match(/<button\b[^>]*>/g) ?? [];
    expect(buttons).toHaveLength(6);
    // Forget token remains available even when the review is incomplete.
    expect(buttons.filter((button) => button.includes('disabled=""'))).toHaveLength(5);
  });

  it("explains how the reviewer token is kept and the Issue is updated", () => {
    const controlPoints = demoProject.controlPoints;
    const html = renderToStaticMarkup(
      createElement(PointDataDownload, {
        project: demoProject,
        controlPoints,
        analysis: analyzeGeoreference(controlPoints, 4000, 3000),
        suggestionPins: []
      })
    );
    expect(html).toContain('type="password"');
    expect(html).toContain("Save token in this browser");
    expect(html).toContain("Forget token");
    expect(html).toContain("local storage across tabs and browser");
    expect(html).toContain("mark it changes requested");
    expect(html).toContain("A Codex operator must still process the queue");
  });
});
