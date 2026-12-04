import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ReviewChat, ReviewChatMessages } from "./ReviewChat";

describe("dedicated review chat", () => {
  it("renders untrusted message text without interpreting HTML", () => {
    const html = renderToStaticMarkup(
      createElement(ReviewChatMessages, {
        messages: [{ id: "a".repeat(64), role: "assistant", text: "<img src=x onerror=alert(1)>" }]
      })
    );
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain("<img");
  });

  it("requires a configured service and submission", () => {
    const html = renderToStaticMarkup(createElement(ReviewChat, { submissionId: "invalid" }));
    expect(html).toContain("A configured review service and valid submission are required.");
    expect(html).toContain("disabled");
  });
});
