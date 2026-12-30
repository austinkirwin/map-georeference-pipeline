import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PointDataDialog } from "./PointDataDialog";

describe("point data dialog", () => {
  it("keeps the review controls mounted in a named, initially closed dialog", () => {
    const html = renderToStaticMarkup(
      createElement(PointDataDialog, null, createElement("input", { defaultValue: "draft" }))
    );

    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain("Done / Approve");
    expect(html).toContain('<dialog class="point-data-dialog" aria-label="Share point data">');
    expect(html).toContain('aria-label="Close share point data"');
    expect(html).toContain('value="draft"');
  });

  it("prevents closing while an approval is being saved", () => {
    const html = renderToStaticMarkup(
      createElement(PointDataDialog, {
        busy: true,
        children: createElement("span", null, "Review")
      })
    );
    expect(html).toContain("Saving approval. Please wait for confirmation.");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-label="Close share point data"/);
  });
});
