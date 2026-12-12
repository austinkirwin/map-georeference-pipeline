import { describe, expect, it, vi } from "vitest";
import { demoProject } from "../data/demoProject";
import { analyzeGeoreference } from "./georeference";
import { buildReviewSubmission } from "./reviewSubmission";
import { buildReviewIssueBody } from "./issueReviewSection";
import {
  clearReviewToken,
  forgetPersistentReviewToken,
  markGitHubReview,
  readReviewToken,
  savePersistentReviewToken,
  saveReviewToken,
  watchPersistentReviewToken,
  type GitHubReviewRequest
} from "./githubReview";

const submission = buildReviewSubmission({
  project: demoProject,
  points: demoProject.controlPoints,
  analysis: analyzeGeoreference(
    demoProject.controlPoints,
    demoProject.historicMap.widthPx,
    demoProject.historicMap.heightPx
  ),
  issueNumber: 42,
  round: 1,
  image: { kind: "repository-review-copy", sha256: "a".repeat(64) },
  createdAt: "2026-01-01T00:00:00.000Z"
});
const request: GitHubReviewRequest = {
  repository: "owner/maps",
  issueNumber: 42,
  mapId: demoProject.id,
  submission,
  token: "T".repeat(24)
};
function testStorage(): Storage {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key)
  } as Storage;
}
const issue = {
  number: 42,
  state: "open",
  repository_url: "https://api.github.com/repos/owner/maps",
  title: "Map intake: " + demoProject.id,
  body: "<!-- map-intake:maps/inbox/" + demoProject.id + "/map.json -->\nHuman context",
  labels: [{ name: "map:intake" }, { name: "queued" }, { name: "needs-review" }]
};
const savedBody = buildReviewIssueBody(issue.body, submission, request.token);
function fetchStub(...responses: Response[]) {
  const fake = vi.fn();
  for (const response of responses) fake.mockResolvedValueOnce(response);
  return fake;
}
function invoke(fake: ReturnType<typeof vi.fn>, input = request) {
  return markGitHubReview(input, fake as unknown as typeof fetch);
}

describe("direct GitHub Issue review", () => {
  it("saves a review section then changes known labels without posting a comment", async () => {
    const saved = { ...issue, body: savedBody };
    const fake = fetchStub(
      Response.json(issue),
      Response.json(issue),
      Response.json(saved),
      Response.json(saved),
      Response.json([]),
      new Response(null, { status: 200 }),
      new Response(null, { status: 200 }),
      Response.json({ ...saved, labels: [{ name: "map:intake" }, { name: "changes-requested" }] })
    );
    expect(await invoke(fake)).toEqual({ status: "submitted" });
    const calls = fake.mock.calls.map(([url, options]) => ({ url, options }));
    expect(calls.every(({ url }) => !url.endsWith("/comments"))).toBe(true);
    expect(calls[2].options.method).toBe("PATCH");
    expect(JSON.parse(calls[2].options.body).body).toBe(savedBody);
    expect(JSON.parse(calls[4].options.body)).toEqual({
      labels: ["changes-requested", "map:intake"]
    });
    expect(calls.every(({ options }) => options.redirect === "error")).toBe(true);
  });
  it("rejects mismatched Issue and map before writing", async () => {
    for (const altered of [
      { ...issue, body: "<!-- map-intake:maps/inbox/other-map/map.json -->" },
      { ...issue, state: "closed" },
      { ...issue, pull_request: {} },
      { ...issue, body: issue.body + issue.body },
      { ...issue, repository_url: "https://api.github.com/repos/other/maps" }
    ]) {
      const fake = fetchStub(Response.json(altered));
      expect(await invoke(fake)).toEqual({ status: "rejected" });
      expect(fake).toHaveBeenCalledTimes(1);
    }
  });
  it("recognizes a single exact manual map identifier and rejects ambiguity", async () => {
    const body = "### Map identifier\n\n" + demoProject.id + "\n\n### Map date\n\n1970";
    const manual = { ...issue, title: "[Map intake]: map", body, labels: [] };
    const manualSaved = { ...manual, body: buildReviewIssueBody(body, submission, request.token) };
    const fake = fetchStub(
      Response.json(manual),
      Response.json(manual),
      Response.json(manualSaved),
      Response.json(manualSaved),
      Response.json([]),
      Response.json({
        ...manualSaved,
        labels: [{ name: "changes-requested" }, { name: "map:intake" }]
      })
    );
    expect(await invoke(fake)).toEqual({ status: "submitted" });
    expect(JSON.parse(fake.mock.calls[4][1].body)).toEqual({
      labels: ["changes-requested", "map:intake"]
    });
    for (const altered of [
      { ...manual, body: body.replace(demoProject.id, "other-map") },
      { ...manual, body: body + "\n### Map identifier\n\n" + demoProject.id },
      { ...manual, body: "### Map date\n\n1970" },
      { ...manual, title: "Unrelated issue" }
    ]) {
      const rejected = fetchStub(Response.json(altered));
      expect(await invoke(rejected)).toEqual({ status: "rejected" });
      expect(rejected).toHaveBeenCalledTimes(1);
    }
  });
  it("does not write if the Issue body changed after reading", async () => {
    const fake = fetchStub(
      Response.json(issue),
      Response.json({ ...issue, body: issue.body + "edited" })
    );
    expect(await invoke(fake)).toEqual({ status: "rejected" });
    expect(fake).toHaveBeenCalledTimes(2);
  });
  it("does not mark the label if writing the body cannot be confirmed", async () => {
    const fake = vi
      .fn()
      .mockResolvedValueOnce(Response.json(issue))
      .mockResolvedValueOnce(Response.json(issue))
      .mockRejectedValueOnce(new Error("network"));
    expect(await invoke(fake)).toEqual({ status: "body-unconfirmed" });
    expect(fake).toHaveBeenCalledTimes(3);
  });
  it("reports saved review but incomplete label update", async () => {
    const saved = { ...issue, body: savedBody };
    const fake = fetchStub(
      Response.json(issue),
      Response.json(issue),
      Response.json(saved),
      Response.json(saved),
      new Response(null, { status: 403 })
    );
    expect(await invoke(fake)).toEqual({ status: "saved-label-incomplete" });
  });
  it("refuses to save a credential, oversized body, or ambiguous existing review marker", async () => {
    const secret = { ...submission, reviewerGuidance: request.token };
    for (const [altered, value] of [
      [issue, secret],
      [{ ...issue, body: issue.body + "x".repeat(60001) }, submission],
      [{ ...issue, body: issue.body + "<!-- georef-review-submission:start -->" }, submission]
    ] as const) {
      const fake = fetchStub(Response.json(altered));
      expect((await invoke(fake, { ...request, submission: value })).status).toBe("invalid-review");
      expect(fake).toHaveBeenCalledTimes(1);
    }
  });
  it("stores an explicitly supplied token only in the given storage", () => {
    const storage = testStorage();
    expect(readReviewToken(storage)).toBeUndefined();
    saveReviewToken(storage, request.token);
    expect(readReviewToken(storage)).toBe(request.token);
    clearReviewToken(storage);
    expect(readReviewToken(storage)).toBeUndefined();
    expect(() => saveReviewToken(storage, "token with spaces")).toThrow();
  });

  it("never promotes a tab-only token without an explicit save, and removes old copies on save or forget", () => {
    const persistent = testStorage();
    const legacy = testStorage();
    saveReviewToken(legacy, request.token);
    expect(readReviewToken(persistent)).toBeUndefined();
    expect(readReviewToken(legacy)).toBe(request.token);

    const replacement = "R".repeat(24);
    savePersistentReviewToken(persistent, replacement, () => legacy);
    expect(readReviewToken(persistent)).toBe(replacement);
    expect(readReviewToken(legacy)).toBeUndefined();

    saveReviewToken(legacy, request.token);
    forgetPersistentReviewToken(persistent, () => legacy);
    expect(readReviewToken(persistent)).toBeUndefined();
    expect(readReviewToken(legacy)).toBeUndefined();
  });

  it("updates token availability when another tab changes storage or this tab regains focus", () => {
    const persistent = testStorage();
    const otherStorage = testStorage();
    const legacy = testStorage();
    const target = new EventTarget();
    const changed = vi.fn();
    const unsubscribe = watchPersistentReviewToken(persistent, target, changed);
    const storageEvent = (storage: Storage) => {
      const event = new Event("storage");
      Object.defineProperty(event, "storageArea", { value: storage });
      target.dispatchEvent(event);
    };
    savePersistentReviewToken(persistent, request.token, () => legacy);
    storageEvent(otherStorage);
    expect(changed).not.toHaveBeenCalled();
    storageEvent(persistent);
    expect(changed).toHaveBeenLastCalledWith(true);
    forgetPersistentReviewToken(persistent, () => legacy);
    target.dispatchEvent(new Event("focus"));
    expect(changed).toHaveBeenLastCalledWith(false);
    unsubscribe();
    changed.mockClear();
    storageEvent(persistent);
    expect(changed).not.toHaveBeenCalled();
  });
});
