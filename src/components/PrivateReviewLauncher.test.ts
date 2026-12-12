import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PrivateReviewLauncher } from "./PrivateReviewLauncher";

describe("local review Issue context", () => {
  it("lets reviewers supply the Issue's map ID while keeping file-based IDs optional", () => {
    const html = renderToStaticMarkup(
      createElement(PrivateReviewLauncher, {
        onOpenIntake: () => {},
        onOpenLocalReview: () => {}
      })
    );
    expect(html).toContain('for="local-map-id"');
    expect(html).toContain("Map ID from the Issue (optional)");
    expect(html).toContain("Use the Issue&#x27;s exact map identifier when marking it for review");
    expect(html).toContain("derived from the file name");
  });
});
