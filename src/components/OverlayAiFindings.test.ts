import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { demoProject } from "../data/demoProject";
import { ModernMapPane } from "./ModernMapPane";
import type { RevisionFinding } from "../lib/reviewRevision";

describe("overlay AI findings", () => {
  it("lists draft findings safely and identifies their target only in overlay review", () => {
    const point = demoProject.controlPoints[0];
    const findings: RevisionFinding[] = [
      { id: "one", text: "Check <road>", target: { kind: "point", pointId: point.id } },
      {
        id: "two",
        text: "Review this area",
        target: { kind: "pixel", historicPixel: { x: 10, y: 20 } }
      },
      { id: "three", text: "Check the overall fit", target: { kind: "map" } }
    ];
    const props = {
      controlPoints: demoProject.controlPoints,
      aiFindings: findings,
      onPick: () => {},
      showOverlay: true,
      overlayOpacity: 0.9,
      overlayStyle: "ink" as const,
      historicImageUrl: demoProject.historicMap.rawImageUrl,
      viewportAspectRatio: 1,
      historicWidth: demoProject.historicMap.widthPx,
      historicHeight: demoProject.historicMap.heightPx
    };
    const html = renderToStaticMarkup(createElement(ModernMapPane, props));
    expect(html).toContain('aria-label="AI review findings"');
    expect(html).toContain("AI finding 1");
    expect(html).toContain("Check &lt;road&gt;");
    expect(html).not.toContain("Check <road>");
    expect(html).toContain("Historic map location");
    expect(html).toContain("Whole map");
    expect(html).toContain("not an approved landmark");
    expect(html).toContain("draft-position markers stay at the reviewed historic image location");
    expect(
      renderToStaticMarkup(createElement(ModernMapPane, { ...props, showOverlay: false }))
    ).not.toContain('aria-label="AI review findings"');
  });

  it("provides actionable guidance when the overlay has no loaded findings", () => {
    const html = renderToStaticMarkup(
      createElement(ModernMapPane, {
        controlPoints: demoProject.controlPoints,
        onPick: () => {},
        showOverlay: true,
        overlayOpacity: 0.9,
        overlayStyle: "ink",
        historicImageUrl: demoProject.historicMap.rawImageUrl,
        viewportAspectRatio: 1,
        historicWidth: demoProject.historicMap.widthPx,
        historicHeight: demoProject.historicMap.heightPx
      })
    );
    expect(html).toContain("follow-up review Issue");
    expect(html).toContain("Preview a proposed point revision");
    expect(html).toContain("does not approve its points");
  });
});
