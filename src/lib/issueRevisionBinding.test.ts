import { describe, expect, it } from "vitest";
import { issueReviewMatches } from "./issueRevisionBinding";

describe("Issue-loaded review binding", () => {
  it("rejects fetched data after changing the map, Issue or review image", () => {
    const loaded = { mapId: "map-one", issueNumber: 3, imageUrl: "/map.png", sourceIssueNumber: 2 };
    const current = { mapId: "map-one", issueNumber: 3, imageUrl: "/map.png" };
    expect(issueReviewMatches(loaded, current)).toBe(true);
    expect(issueReviewMatches(loaded, { ...current, mapId: "map-two" })).toBe(false);
    expect(issueReviewMatches(loaded, { ...current, issueNumber: 4 })).toBe(false);
    expect(issueReviewMatches(loaded, { ...current, imageUrl: "/different.png" })).toBe(false);
    expect(issueReviewMatches(undefined, current)).toBe(true);
  });
});
