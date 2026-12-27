import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { demoProject } from "../data/demoProject";
import { ModernMapPane } from "./ModernMapPane";
import { AiReviewFindings } from "./AiReviewFindings";
import type { RevisionFinding } from "../lib/reviewRevision";

describe("AI review findings", () => {
  it("shows the edit sidebar findings and checkboxes without nonfunctional map-focus buttons", () => {
    const html = renderToStaticMarkup(
      createElement(AiReviewFindings, {
        title: "AI findings in this draft",
        navigationEnabled: false,
        showReviewerFindings: false,
        findings: [{ id: "one", text: "Check the crossing", target: { kind: "map" } }],
        completedFindingIds: ["one"],
        onToggleFinding: () => {},
        controlPoints: demoProject.controlPoints,
        transformAvailable: true,
        onSelect: () => {}
      })
    );
    expect(html).toContain("AI findings in this draft");
    expect(html).toContain("Check the crossing");
    expect(html).toContain('aria-label="Mark AI finding 1 complete"');
    expect(html).toMatch(/<input\b[^>]*\bchecked/);
    expect(html).toContain("Use the comparison map to locate findings.");
    expect(html).not.toContain("aria-pressed=");
    expect(html).not.toContain('aria-label="Reviewer pins"');
  });

  it("marks only acknowledged AI findings checked, with independently focusable map buttons", () => {
    const html = renderToStaticMarkup(
      createElement(AiReviewFindings, {
        findings: [
          { id: "one", text: "Check the crossing", target: { kind: "map" } },
          { id: "two", text: "Check the bridge", target: { kind: "map" } }
        ],
        completedFindingIds: ["one"],
        onToggleFinding: () => {},
        controlPoints: demoProject.controlPoints,
        transformAvailable: true,
        onSelect: () => {}
      })
    );
    const inputs = [...html.matchAll(/<input\b[^>]*>/g)].map((match) => match[0]);
    expect(inputs).toHaveLength(2);
    expect(inputs[0]).toContain('aria-label="Mark AI finding 1 complete"');
    expect(inputs[0]).toContain('type="checkbox"');
    expect(inputs[0]).toMatch(/\bchecked(?:="")?/);
    expect(inputs[1]).toContain('aria-label="Mark AI finding 2 complete"');
    expect(inputs[1]).not.toMatch(/\bchecked(?:="")?/);
    for (const button of html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? []) {
      expect(button).not.toContain("<input");
    }
  });

  it("prominently displays a stale draft warning in Compare points", () => {
    const html = renderToStaticMarkup(
      createElement(AiReviewFindings, {
        findings: [],
        draftWarning: "This AI review is based on an earlier submission.",
        controlPoints: demoProject.controlPoints,
        transformAvailable: false,
        onSelect: () => {}
      })
    );
    expect(html).toContain("This AI review is based on an earlier submission.");
    expect(html).toContain('role="status"');
    expect(html).toContain("is-warning");
  });

  it("lists draft findings safely and identifies their targets", () => {
    const point = demoProject.controlPoints[0];
    const findings: RevisionFinding[] = [
      {
        id: "one",
        text: "Projected residual 69.7 m. Check <road>.",
        target: { kind: "point", pointId: point.id }
      },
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
    expect(html).toContain("Fit Point 1");
    expect(html).toContain("Check &lt;road&gt;");
    expect(html).not.toContain("Check <road>");
    expect(html).not.toContain("69.7");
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
    expect(html).toContain("map Issue");
    expect(html).toContain("Preview a proposed point revision");
    expect(html).toContain("does not approve its points");
  });

  it("shows reviewer notes separately with their original text and distinct marker", () => {
    const html = renderToStaticMarkup(
      createElement(AiReviewFindings, {
        findings: [{ id: "ai", text: "Check the crossing", target: { kind: "map" } }],
        reviewerFindings: [
          {
            id: "source-reviewer-pin:1",
            origin: "reviewer",
            reviewerPinNumber: 1,
            text: "Check <alignment>",
            linkedPinNumbers: [2, 3],
            target: { kind: "pixel", historicPixel: { x: 20, y: 30 } }
          }
        ],
        controlPoints: demoProject.controlPoints,
        transformAvailable: true,
        onSelect: () => {}
      })
    );
    expect(html.indexOf("AI review findings")).toBeLessThan(html.indexOf("Reviewer pins"));
    expect(html).toContain("reviewer-finding-number");
    expect(html).toContain("R1");
    expect(html).toContain("Check &lt;alignment&gt;");
    expect(html).toContain("Connected to reviewer");
    expect(html).toContain("2, 3");
    expect(html).not.toContain("Check <alignment>");
  });

  it("can render reviewer notes separately from the AI findings list", () => {
    const html = renderToStaticMarkup(
      createElement(AiReviewFindings, {
        showAiFindings: false,
        findings: [{ id: "ai", text: "Check the crossing", target: { kind: "map" } }],
        reviewerFindings: [
          {
            id: "source-reviewer-pin:1",
            origin: "reviewer",
            reviewerPinNumber: 1,
            text: "Check alignment",
            target: { kind: "pixel", historicPixel: { x: 20, y: 30 } }
          }
        ],
        controlPoints: demoProject.controlPoints,
        transformAvailable: true,
        onSelect: () => {}
      })
    );
    expect(html).not.toContain('aria-label="AI review findings"');
    expect(html).not.toContain("Check the crossing");
    expect(html).toContain('aria-label="Reviewer pins"');
    expect(html).toContain("Check alignment");
  });
});
