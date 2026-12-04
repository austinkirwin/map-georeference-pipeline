import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ReviewHandoffSubmission } from "./ReviewHandoffSubmission";

describe("optional review service controls", () => {
  it("is disabled and describes the manual route when no service is configured", () => {
    const html = renderToStaticMarkup(
      createElement(ReviewHandoffSubmission, {
        mapId: "example-map",
        issueNumber: 42,
        prepareSubmission: vi.fn()
      })
    );
    expect(html).toContain("Automatic submission is not configured");
    expect(html).toContain("The historic image is not included");
    expect(html).toContain("A queued request is not confirmation that a chat exists");
    expect(html).toContain('disabled=""');
    expect(html).toContain("Submit for AI review and close Issue");
  });
});
