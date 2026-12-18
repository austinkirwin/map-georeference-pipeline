import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { demoProject } from "../data/demoProject";
import { ModernMapPane } from "./ModernMapPane";
import { AiReviewFindings } from "./AiReviewFindings";
import type { RevisionFinding } from "../lib/reviewRevision";

describe("AI review findings", () => {
  it("lists draft findings safely and identifies their targets", () => {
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
    const html = renderToStaticMarkup(
      createElement(AiReviewFindings, {
        findings,
        controlPoints: props.controlPoints,
        transformAvailable: true,
        onSelect: () => {}
      })
    );
    expect(html).toContain('aria-label="AI review findings"');
    expect(html).toContain("AI finding 1");
    expect(html).toContain("Check &lt;road&gt;");
    expect(html).not.toContain("Check <road>");
    expect(html).toContain("Historic map location");
    expect(html).toContain("Whole map");
    expect(renderToStaticMarkup(createElement(ModernMapPane, props))).not.toContain(
      'aria-label="AI review findings"'
    );
  });

  it("provides actionable guidance when no findings are loaded", () => {
    const html = renderToStaticMarkup(
      createElement(AiReviewFindings, {
        findings: [],
        controlPoints: demoProject.controlPoints,
        transformAvailable: false,
        onSelect: () => {}
      })
    );
    expect(html).toContain("follow-up review Issue");
    expect(html).toContain("Preview a proposed point revision");
    expect(html).toContain("does not approve its points");
  });
});
