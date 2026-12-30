import { describe, expect, it, vi } from "vitest";
import { demoProject } from "../data/demoProject";
import { analyzeGeoreference } from "./georeference";
import { buildReviewSubmission } from "./reviewSubmission";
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
  token: "T".repeat(24),
  expectedSubmissionSha: null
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
const savedSha = "a".repeat(40);
const savedText = JSON.stringify(submission, null, 2);
function savedFile(text = savedText, sha = savedSha) {
  const bytes = new TextEncoder().encode(text);
  return Response.json({
    type: "file",
    sha,
    encoding: "base64",
    content: btoa(String.fromCharCode(...bytes)),
    size: bytes.length
  });
}
const missingFile = () => new Response(null, { status: 404 });
const branch = () => Response.json({ name: "georeference-review-data" });
function fetchStub(...responses: Response[]) {
  const fake = vi.fn();
  for (const response of responses) fake.mockResolvedValueOnce(response);
  return fake;
}
function invoke(fake: ReturnType<typeof vi.fn>, input = request) {
  return markGitHubReview(input, fake as unknown as typeof fetch);
}

describe("direct GitHub Issue review", () => {
  it("saves a review file then changes known labels without changing the Issue body", async () => {
    const fake = fetchStub(
      Response.json(issue),
      branch(),
      missingFile(),
      Response.json(issue),
      Response.json({}),
      branch(),
      savedFile(),
      Response.json([]),
      new Response(null, { status: 200 }),
      new Response(null, { status: 200 }),
      Response.json({ ...issue, labels: [{ name: "map:intake" }, { name: "changes-requested" }] })
    );
    expect(await invoke(fake)).toEqual({ status: "submitted", savedSubmissionSha: savedSha });
    const calls = fake.mock.calls.map(([url, options]) => ({ url, options }));
    expect(calls.every(({ url }) => !url.endsWith("/comments"))).toBe(true);
    expect(calls.every(({ options }) => options.method !== "PATCH")).toBe(true);
    expect(calls[4].options.method).toBe("PUT");
    expect(calls.every(({ url }) => url.startsWith("https://api.github.com/"))).toBe(true);
    expect(calls.every(({ url }) => !url.includes(request.token))).toBe(true);
    const file = JSON.parse(calls[4].options.body);
    expect(file.branch).toBe("georeference-review-data");
    expect(
      new TextDecoder().decode(Uint8Array.from(atob(file.content), (c) => c.charCodeAt(0)))
    ).toBe(savedText);
    expect(JSON.parse(calls[7].options.body)).toEqual({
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
    const fake = fetchStub(
      Response.json(manual),
      branch(),
      missingFile(),
      Response.json(manual),
      Response.json({}),
      branch(),
      savedFile(),
      Response.json([]),
      Response.json({
        ...manual,
        labels: [{ name: "changes-requested" }, { name: "map:intake" }]
      })
    );
    expect(await invoke(fake)).toEqual({ status: "submitted", savedSubmissionSha: savedSha });
    expect(JSON.parse(fake.mock.calls[7][1].body)).toEqual({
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
      branch(),
      missingFile(),
      Response.json({ ...issue, body: issue.body + "edited" })
    );
    expect(await invoke(fake)).toEqual({ status: "rejected" });
    expect(fake).toHaveBeenCalledTimes(4);
  });
  it("does not mark the label if writing the body cannot be confirmed", async () => {
    const fake = vi
      .fn()
      .mockResolvedValueOnce(Response.json(issue))
      .mockResolvedValueOnce(branch())
      .mockResolvedValueOnce(missingFile())
      .mockResolvedValueOnce(Response.json(issue))
      .mockRejectedValueOnce(new Error("network"));
    expect(await invoke(fake)).toEqual({ status: "body-unconfirmed" });
    expect(fake).toHaveBeenCalledTimes(5);
  });
  it.each([
    [401, "HTTP 401"],
    [403, "Contents read and write"],
    [404, "repository access"],
    [429, "rate-limited"],
    [409, "Download the review submission JSON"],
    [422, "Download the review submission JSON"]
  ])(
    "explains a rejected file write (HTTP %i) without exposing the response",
    async (status, hint) => {
      const fake = fetchStub(
        Response.json(issue),
        branch(),
        missingFile(),
        Response.json(issue),
        new Response(`Do not show ${request.token}`, { status })
      );
      const result = await invoke(fake);
      expect(result.status).toBe("invalid-review");
      if (result.status === "invalid-review") {
        expect(result.message).toContain(hint);
        expect(result.message).not.toContain(request.token);
        expect(result.message).not.toContain("Do not show");
      }
      expect(fake).toHaveBeenCalledTimes(5);
      expect(fake.mock.calls.every(([url]) => !String(url).endsWith("/labels"))).toBe(true);
    }
  );
  it("reports a server error as unconfirmed and does not label the Issue", async () => {
    const fake = fetchStub(
      Response.json(issue),
      branch(),
      missingFile(),
      Response.json(issue),
      new Response(null, { status: 503 })
    );
    expect(await invoke(fake)).toEqual({ status: "body-unconfirmed" });
    expect(fake).toHaveBeenCalledTimes(5);
  });
  it("reports saved review but incomplete label update", async () => {
    const fake = fetchStub(
      Response.json(issue),
      branch(),
      missingFile(),
      Response.json(issue),
      Response.json({}),
      branch(),
      savedFile(),
      new Response(null, { status: 403 })
    );
    expect(await invoke(fake)).toEqual({
      status: "saved-label-incomplete",
      savedSubmissionSha: savedSha
    });
  });
  it("refuses to save credentials, embedded images, or excessively large reviews", async () => {
    for (const value of [
      { ...submission, reviewerGuidance: request.token },
      { ...submission, reviewerGuidance: "data:image/png;base64,aaaa" },
      { ...submission, reviewerGuidance: "x".repeat(513 * 1024) }
    ]) {
      const fake = fetchStub(Response.json(issue));
      expect((await invoke(fake, { ...request, submission: value })).status).toBe("invalid-review");
      expect(fake).toHaveBeenCalledTimes(1);
    }
  });
  it("does not overwrite a review changed since the Page loaded", async () => {
    const fake = fetchStub(Response.json(issue), branch(), savedFile());
    expect((await invoke(fake)).status).toBe("invalid-review");
    expect(fake).toHaveBeenCalledTimes(3);
  });
  it("does not mark an Issue if the data branch is unavailable", async () => {
    const fake = fetchStub(Response.json(issue), new Response(null, { status: 404 }));
    const result = await invoke(fake);
    expect(result.status).toBe("invalid-review");
    if (result.status === "invalid-review") expect(result.message).toContain("branch");
    expect(fake).toHaveBeenCalledTimes(2);
  });
  it("does not mark an Issue if the saved file cannot be verified", async () => {
    const fake = fetchStub(
      Response.json(issue),
      branch(),
      missingFile(),
      Response.json(issue),
      Response.json({}),
      branch(),
      savedFile("different text")
    );
    expect(await invoke(fake)).toEqual({ status: "body-unconfirmed" });
    expect(fake).toHaveBeenCalledTimes(7);
  });
  it("uses the originally observed SHA to update an existing file", async () => {
    const fake = fetchStub(
      Response.json(issue),
      branch(),
      savedFile(),
      Response.json(issue),
      new Response(null, { status: 409 })
    );
    expect((await invoke(fake, { ...request, expectedSubmissionSha: savedSha })).status).toBe(
      "invalid-review"
    );
    expect(JSON.parse(fake.mock.calls[4][1].body).sha).toBe(savedSha);
    expect(fake).toHaveBeenCalledTimes(5);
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
