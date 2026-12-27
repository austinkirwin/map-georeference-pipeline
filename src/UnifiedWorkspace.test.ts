import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";

describe("unified map review workspace", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("offers an overlay and a side-by-side editor in the same workspace", () => {
    vi.stubGlobal("window", {
      location: { search: "" },
      localStorage: { getItem: () => null }
    });
    const html = renderToStaticMarkup(createElement(App));
    expect(html).toContain('aria-label="Unified map editor"');
    expect(html).toContain('aria-label="Modern reference map"');
    expect(html).toContain('aria-label="Map viewing mode"');
    expect(html).toMatch(/<button\b[^>]*aria-pressed="false"[^>]*>Side-by-side<\/button>/);
    expect(html).toMatch(/<button\b[^>]*aria-pressed="true"[^>]*>Overlay<\/button>/);
    expect(html).toMatch(/class="workspace-historic-pane"[^>]*\bhidden/);
    expect(html).toContain('id="overlay-opacity"');
    expect(html).toContain('aria-label="Review task bar"');
    expect(html).toContain("<summary>AI review findings</summary>");
    expect(html).toContain("<summary>Map suggestions</summary>");
    expect(html).toContain("<summary>Reviewer pins</summary>");
    expect(html).toContain("Transform review");
    expect(html).toContain("Submit");
    expect(html).not.toContain("Fit and check residuals");
    expect(html).not.toContain("Done — review overlay");
  });
});
