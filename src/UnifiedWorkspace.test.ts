import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";

describe("unified map review workspace", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("presents the overlay, point comparison, historic editor, and submit control together", () => {
    vi.stubGlobal("window", {
      location: { search: "" },
      localStorage: { getItem: () => null }
    });
    const html = renderToStaticMarkup(createElement(App));
    expect(html).toContain('aria-label="Unified map editor"');
    expect(html).toContain('aria-label="Modern reference map"');
    expect(html).toContain('aria-label="Point comparison"');
    expect(html).toContain('id="overlay-opacity"');
    expect(html).toContain("Hide historic scan");
    expect(html).toContain("Submit");
    expect(html).not.toContain("Side-by-side edit</button>");
    expect(html).not.toContain("Done — review overlay");
  });
});
