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
    expect(html).toContain('<dialog class="point-data-dialog" aria-label="Share point data">');
    expect(html).toContain('aria-label="Close share point data"');
    expect(html).toContain('value="draft"');
  });
});
