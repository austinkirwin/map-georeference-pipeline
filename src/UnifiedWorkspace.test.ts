import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";

/** Inspect a rendered div and its descendants without relying on a browser DOM. */
function divContents(html: string, className: string): string {
  const start = html.indexOf(`<div class="${className}"`);
  if (start < 0) throw new Error(`Missing ${className} element.`);
  const tags = /<\/?div(?:\s[^>]*)?>/g;
  tags.lastIndex = start;
  let depth = 0;
  for (let match = tags.exec(html); match; match = tags.exec(html)) {
    depth += match[0].startsWith("</") ? -1 : 1;
    if (depth === 0) return html.slice(start, tags.lastIndex);
  }
  throw new Error(`Unclosed ${className} element.`);
}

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
    const mapFrame = divContents(html, "workspace-maps is-overlay");
    expect(mapFrame).toContain('aria-label="Historic overlay map"');
    expect(mapFrame).toContain('aria-label="Modern reference map"');
    expect(mapFrame).toContain('aria-label="Historical scan"');
    expect(mapFrame).toContain('aria-label="Historic map controls"');
    expect(mapFrame).toMatch(/class="workspace-historic-pane"[^>]*\bhidden/);
    const mapStage = divContents(html, "modern-map-stage");
    const mapToolbar = divContents(mapStage, "overlay-pin-toolbar");
    expect(mapToolbar).toContain('aria-label="Place suggestion pins"');
    expect(mapToolbar).toContain('aria-label="Map viewing mode"');
    expect(mapToolbar).toContain('class="workspace-map-opacity"');
    expect(mapToolbar).toContain('for="overlay-opacity"');
    expect(mapToolbar).toContain('id="overlay-opacity"');
    expect(html.match(/id="overlay-opacity"/g)).toHaveLength(1);
    expect(mapToolbar).toContain('class="workspace-map-display"');
    expect(mapToolbar).toContain('for="overlay-style"');
    expect(mapToolbar).toContain('id="overlay-style"');
    expect(mapToolbar.indexOf('id="overlay-style"')).toBeGreaterThan(
      mapToolbar.indexOf('id="overlay-opacity"')
    );
    expect(html.match(/id="overlay-style"/g)).toHaveLength(1);
    expect(mapToolbar).toContain("Transparent light background");
    expect(mapToolbar).toContain("Original translucent scan");
    expect(mapToolbar).toContain("<summary>AI review findings</summary>");
    expect(mapToolbar).toContain("<summary>Map suggestions</summary>");
    expect(mapToolbar).toContain("<summary>Reviewer pins</summary>");
    expect(html).not.toContain('aria-label="Review task bar"');
    expect(html).toContain("Transform review");
    expect(html).toContain("Submit");
    expect(html).not.toContain("Fit and check residuals");
    expect(html).not.toContain("Done — review overlay");
  });
});
