import { describe, expect, it, vi } from "vitest";
import {
  clearReviewToken,
  forgetPersistentReviewToken,
  postGitHubReview,
  readReviewToken,
  savePersistentReviewToken,
  saveReviewToken,
  watchPersistentReviewToken,
  type GitHubReviewRequest
} from "./githubReview";

const request: GitHubReviewRequest = {
  repository: "owner/maps",
  issueNumber: 42,
  mapId: "kentwood-map",
  comment: "<!-- georef-control-points:map=kentwood-map;issue=42 -->\nDraft review",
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
  title: "Map intake: kentwood-map",
  body: "<!-- map-intake:maps/inbox/kentwood-map/map.json -->",
  labels: [{ name: "map:intake" }, { name: "queued" }, { name: "needs-review" }]
};

function fetchStub(...responses: Response[]) {
  const fake = vi.fn();
  for (const response of responses) fake.mockResolvedValueOnce(response);
  return fake;
}

function invoke(fake: ReturnType<typeof vi.fn>, input = request) {
  return postGitHubReview(input, fake as unknown as typeof fetch);
}

describe("direct GitHub Issue review", () => {
  it("posts exactly once and changes only recognized workflow labels", async () => {
    const fake = fetchStub(
      Response.json(issue),
      Response.json(
        { id: 789, issue_url: "https://api.github.com/repos/owner/maps/issues/42" },
        { status: 201 }
      ),
      Response.json(issue),
      Response.json([]),
      new Response(null, { status: 200 }),
      new Response(null, { status: 200 }),
      Response.json({ ...issue, labels: [{ name: "map:intake" }, { name: "changes-requested" }] })
    );
    expect(await invoke(fake)).toEqual({ status: "posted", commentId: 789 });
    expect(fake).toHaveBeenCalledTimes(7);
    const requests = fake.mock.calls.map(([url, options]) => ({ url, options }));
    expect(requests[1].url).toBe("https://api.github.com/repos/owner/maps/issues/42/comments");
    expect(requests[1].options.method).toBe("POST");
    expect(JSON.parse(requests[1].options.body)).toEqual({ body: request.comment });
    expect(JSON.parse(requests[3].options.body)).toEqual({ labels: ["changes-requested"] });
    expect(requests.slice(4, 6).map(({ url }) => url)).toEqual([
      "https://api.github.com/repos/owner/maps/issues/42/labels/queued",
      "https://api.github.com/repos/owner/maps/issues/42/labels/needs-review"
    ]);
    expect(requests.every(({ options }) => options.redirect === "error")).toBe(true);
  });

  it("rejects wrong map, closed Issues, pull requests and ambiguous intake markers before writing", async () => {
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

  it("supports a clearly named manual intake Issue and rejects mismatching comments", async () => {
    const manual = { ...issue, body: null, title: "Map intake: kentwood-map", labels: [] };
    const fake = fetchStub(
      Response.json(manual),
      Response.json({ id: 789, issue_url: "https://api.github.com/repos/owner/maps/issues/42" }),
      Response.json(manual),
      Response.json([]),
      Response.json({ ...manual, labels: [{ name: "changes-requested" }] })
    );
    expect(await invoke(fake)).toEqual({ status: "posted", commentId: 789 });
    const noCall = vi.fn();
    expect(
      await invoke(noCall, { ...request, comment: request.comment.replace("issue=42", "issue=43") })
    ).toEqual({ status: "rejected" });
    expect(noCall).not.toHaveBeenCalled();
  });

  it("associates a manual Issue Form using its single exact map identifier field", async () => {
    const body = "### Map identifier\r\n\r\nkentwood-map\r\n\r\n### Map date\r\n\r\n1970";
    const manual = { ...issue, title: "[Map intake]: Kentwood", body, labels: [] };
    const fake = fetchStub(
      Response.json(manual),
      Response.json({ id: 789, issue_url: "https://api.github.com/repos/owner/maps/issues/42" }),
      Response.json(manual),
      Response.json([]),
      Response.json({ ...manual, labels: [{ name: "changes-requested" }] })
    );
    expect(await invoke(fake)).toEqual({ status: "posted", commentId: 789 });
    for (const altered of [
      { ...manual, body: body.replace("kentwood-map", "other-map") },
      { ...manual, body: body.replace("kentwood-map", "kentwood-map\nother-map") },
      { ...manual, body: body + "\n### Map identifier\n\nkentwood-map" },
      { ...manual, body: "### Map date\n\n1970" },
      { ...manual, title: "Unrelated issue" },
      {
        ...manual,
        title: "Map intake: kentwood-map",
        body: body.replace("kentwood-map", "other-map")
      }
    ]) {
      const rejected = fetchStub(Response.json(altered));
      expect(await invoke(rejected)).toEqual({ status: "rejected" });
      expect(rejected).toHaveBeenCalledTimes(1);
    }
  });

  it("reports an uncertain comment write without repeating it", async () => {
    const fake = vi
      .fn()
      .mockResolvedValueOnce(Response.json(issue))
      .mockRejectedValueOnce(new Error("network"));
    expect(await invoke(fake)).toEqual({ status: "unknown" });
    expect(fake).toHaveBeenCalledTimes(2);
  });

  it("never includes the active token in a posted comment", async () => {
    const fake = vi.fn();
    const input = { ...request, comment: request.comment + "\n" + request.token };
    expect(await invoke(fake, input)).toEqual({ status: "rejected" });
    expect(fake).not.toHaveBeenCalled();
    const anotherToken = { ...request, comment: request.comment + "\n" + "ghp_" + "a".repeat(24) };
    expect(await invoke(fake, anotherToken)).toEqual({ status: "rejected" });
    expect(fake).not.toHaveBeenCalled();
  });

  it("reports a confirmed comment with incomplete labeling without posting it again", async () => {
    const fake = fetchStub(
      Response.json(issue),
      Response.json({ id: 789, issue_url: "https://api.github.com/repos/owner/maps/issues/42" }),
      Response.json(issue),
      new Response(null, { status: 403 })
    );
    expect(await invoke(fake)).toEqual({ status: "posted-label-incomplete", commentId: 789 });
    expect(fake).toHaveBeenCalledTimes(4);
  });

  it("detects a conflicting state on the final read and reports partial completion", async () => {
    const noPriorStatus = { ...issue, labels: [{ name: "map:intake" }] };
    const fake = fetchStub(
      Response.json(noPriorStatus),
      Response.json({ id: 789, issue_url: "https://api.github.com/repos/owner/maps/issues/42" }),
      Response.json(noPriorStatus),
      Response.json([]),
      Response.json({ ...issue, labels: [{ name: "changes-requested" }, { name: "APPROVED" }] })
    );
    expect(await invoke(fake)).toEqual({ status: "posted-label-incomplete", commentId: 789 });
    expect(fake).toHaveBeenCalledTimes(5);
  });

  it("recognizes workflow labels case-insensitively while preserving their actual delete path", async () => {
    const prior = { ...issue, labels: [{ name: "Queued" }, { name: "map:intake" }] };
    const fake = fetchStub(
      Response.json(prior),
      Response.json({ id: 789, issue_url: "https://api.github.com/repos/owner/maps/issues/42" }),
      Response.json(prior),
      Response.json([]),
      new Response(null, { status: 200 }),
      Response.json({ ...issue, labels: [{ name: "Changes-Requested" }] })
    );
    expect(await invoke(fake)).toEqual({ status: "posted", commentId: 789 });
    expect(fake.mock.calls[4][0]).toBe(
      "https://api.github.com/repos/owner/maps/issues/42/labels/Queued"
    );
  });

  it("does not update labels after another reviewer changes the status during posting", async () => {
    const fake = fetchStub(
      Response.json(issue),
      Response.json({ id: 789, issue_url: "https://api.github.com/repos/owner/maps/issues/42" }),
      Response.json({ ...issue, labels: [{ name: "approved" }, { name: "map:intake" }] })
    );
    expect(await invoke(fake)).toEqual({ status: "posted-label-incomplete", commentId: 789 });
    expect(fake).toHaveBeenCalledTimes(3);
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
