import { describe, expect, it } from "vitest";
import { intakeReviewBaseUrl, intakeReviewUrl } from "./intake-review-url.mjs";

describe("intake picker links", () => {
  const repo = { owner: "Owner", repo: "maps" };
  it("uses a configured Render URL and adds the map and Issue", () => {
    const result = intakeReviewBaseUrl({
      ...repo,
      pickerUrl: "https://review.example/",
      pagesUrl: "https://owner.github.io/maps/"
    });
    expect(intakeReviewUrl(result.url, "kentwood-map", 42)).toBe(
      "https://review.example/?map=kentwood-map&issue=42"
    );
  });
  it("preserves legacy Pages settings and defaults during migration", () => {
    expect(intakeReviewBaseUrl({ ...repo, pagesUrl: "https://example.org/picker/" }).url.href).toBe(
      "https://example.org/picker/"
    );
    expect(intakeReviewBaseUrl(repo).url.href).toBe("https://owner.github.io/maps/");
    expect(intakeReviewBaseUrl({ owner: "Owner", repo: "owner.github.io" }).url.href).toBe(
      "https://owner.github.io/"
    );
  });
  it("rejects unsafe URL configurations and falls back safely", () => {
    for (const pickerUrl of ["http://unsafe.example/", "https://user:pass@example.org/", "bad"]) {
      const result = intakeReviewBaseUrl({ ...repo, pickerUrl });
      expect(result.fallbackUsed).toBe(true);
      expect(result.url.href).toBe("https://owner.github.io/maps/");
    }
  });
});
