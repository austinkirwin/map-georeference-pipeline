import { describe, expect, it, vi } from "vitest";
import { loadIssueRevision, type IssueRevisionRequest } from "./issueRevisionLoader";
import { readReviewFile } from "./githubReviewStorage";

vi.mock("./githubReviewStorage", () => ({
  readReviewFile: vi.fn().mockResolvedValue(null)
}));

const token = "t".repeat(32);
const request: IssueRevisionRequest = {
  repository: "owner/maps",
  mapId: "kentwood-map",
  issueNumber: 20,
  token
};
const publicRequest: IssueRevisionRequest = {
  repository: request.repository,
  mapId: request.mapId,
  issueNumber: request.issueNumber
};
const encoder = new TextEncoder();
const text = (value: Uint8Array) => new TextDecoder().decode(value);
const b64 = (value: string) => btoa(String.fromCharCode(...encoder.encode(value)));
async function sha(value: string) {
  const result = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return [...new Uint8Array(result)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function fixture() {
  const source = JSON.stringify({
    format: "map-georeference-review-submission",
    version: "1.0",
    status: "draft",
    mapId: "kentwood-map",
    issueNumber: 12,
    round: 1,
    suggestion: "Vérifier l’intersection"
  });
  const revision = JSON.stringify({
    format: "map-georeference-ai-revision",
    version: "1.0",
    status: "draft",
    mapId: "kentwood-map",
    round: 1,
    sourceSubmissionId: await sha(source),
    findings: [{ id: "one", text: "Vérifier", target: { kind: "map" } }]
  });
  const sourceBody = [
    "<!-- map-intake:maps/inbox/kentwood-map/map.json -->",
    "<!-- georef-review-submission:start -->",
    "<!-- georef-review-submission-json-base64:start -->",
    b64(source),
    "<!-- georef-review-submission-json-base64:end -->",
    "<!-- georef-review-submission:end -->"
  ].join("\n");
  const followupBody = [
    "### Map identifier",
    "",
    "kentwood-map",
    "",
    "### Review context",
    "<!-- georef-ai-revision-bundle:start -->",
    "source-issue:12",
    `revision-sha256:${await sha(revision)}`,
    "<!-- georef-ai-revision-json-base64:start -->",
    b64(revision),
    "<!-- georef-ai-revision-json-base64:end -->",
    "<!-- georef-ai-revision-bundle:end -->"
  ].join("\n");
  const issue = (number: number, body: string, state = "open") => ({
    number,
    state,
    repository_url: "https://api.github.com/repos/owner/maps",
    title: number === 20 ? "[Map intake]: AI review" : "Map intake: kentwood-map",
    body
  });
  return {
    source,
    revision,
    followup: issue(20, followupBody),
    original: issue(12, sourceBody, "closed")
  };
}

function stub(...responses: Response[]) {
  const fake = vi.fn();
  for (const response of responses) fake.mockResolvedValueOnce(response);
  return fake as ReturnType<typeof vi.fn> & typeof fetch;
}

describe("loading a follow-up review from GitHub", () => {
  async function sameIssueFixture() {
    const data = await fixture();
    const revisionStart = data.followup.body.indexOf("<!-- georef-ai-revision-bundle:start -->");
    const revisionEnd =
      data.followup.body.indexOf("<!-- georef-ai-revision-bundle:end -->") +
      "<!-- georef-ai-revision-bundle:end -->".length;
    const revisionBundle = data.followup.body.slice(revisionStart, revisionEnd);
    const body = [
      data.original.body,
      "<!-- georef-ai-drafts:start -->",
      "## AI review — draft 2",
      "<!-- georef-ai-draft-number:2 -->",
      "<!-- georef-ai-draft-source-base64:start -->",
      b64(data.source),
      "<!-- georef-ai-draft-source-base64:end -->",
      revisionBundle,
      "<!-- georef-ai-drafts:end -->"
    ].join("\n");
    return { ...data, same: { ...data.original, body, state: "open" } };
  }

  it("prefers a repository draft and verifies the exact source against the latest submission", async () => {
    const data = await sameIssueFixture();
    const newSource = JSON.stringify({ ...JSON.parse(data.source), round: 3 });
    const newRevision = JSON.stringify({
      ...JSON.parse(data.revision),
      round: 3,
      sourceSubmissionId: await sha(newSource),
      findings: [{ id: "new", text: "Current finding", target: { kind: "map" } }]
    });
    const draft = JSON.stringify({
      format: "map-georeference-ai-draft-bundle",
      version: "1.0",
      mapId: request.mapId,
      issueNumber: 12,
      draftNumber: 3,
      sourceBase64: b64(newSource),
      revisionBase64: b64(newRevision)
    });
    vi.mocked(readReviewFile)
      .mockResolvedValueOnce({ sha: "1".repeat(40), text: draft })
      .mockResolvedValueOnce({ sha: "2".repeat(40), text: newSource });
    const loaded = await loadIssueRevision(
      { ...request, issueNumber: 12 },
      stub(Response.json(data.same))
    );
    expect(text(loaded.revisionBytes)).toBe(newRevision);
    expect(loaded.draftNumber).toBe(3);
    expect(loaded.currentSubmissionMatches).toBe(true);
  });

  it("marks the stored draft stale after a newer submission", async () => {
    const data = await sameIssueFixture();
    const draft = JSON.stringify({
      format: "map-georeference-ai-draft-bundle",
      version: "1.0",
      mapId: request.mapId,
      issueNumber: 12,
      draftNumber: 2,
      sourceBase64: b64(data.source),
      revisionBase64: b64(data.revision)
    });
    vi.mocked(readReviewFile)
      .mockResolvedValueOnce({ sha: "1".repeat(40), text: draft })
      .mockResolvedValueOnce({
        sha: "2".repeat(40),
        text: data.source.replace("Vérifier", "Later")
      });
    const loaded = await loadIssueRevision(
      { ...request, issueNumber: 12 },
      stub(Response.json(data.same))
    );
    expect(loaded.currentSubmissionMatches).toBe(false);
  });

  it("rejects malformed stored drafts without falling back to legacy findings", async () => {
    const data = await sameIssueFixture();
    vi.mocked(readReviewFile)
      .mockResolvedValueOnce({ sha: "1".repeat(40), text: "not json" })
      .mockResolvedValueOnce(null);
    await expect(
      loadIssueRevision({ ...request, issueNumber: 12 }, stub(Response.json(data.same)))
    ).rejects.toThrow("not valid JSON");
  });

  it("compares a legacy draft with a newer repository submission", async () => {
    const data = await sameIssueFixture();
    vi.mocked(readReviewFile)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        sha: "2".repeat(40),
        text: data.source.replace("Vérifier", "Later")
      });
    const loaded = await loadIssueRevision(
      { ...request, issueNumber: 12 },
      stub(Response.json(data.same))
    );
    expect(loaded.currentSubmissionMatches).toBe(false);
  });

  it("does not assert that a legacy draft is current when the data branch cannot be verified", async () => {
    const data = await sameIssueFixture();
    vi.mocked(readReviewFile)
      .mockImplementationOnce(async (_location, _fetch, _file, options) => {
        options?.onMissingBranch?.();
        return null;
      })
      .mockResolvedValueOnce(null);
    const loaded = await loadIssueRevision(
      { ...request, issueNumber: 12 },
      stub(Response.json(data.same))
    );
    expect(text(loaded.revisionBytes)).toBe(data.revision);
    expect(loaded.currentSubmissionMatches).toBe(false);
  });

  it("loads a numbered same-Issue draft and its exact source snapshot with one request", async () => {
    const data = await sameIssueFixture();
    const fake = stub(Response.json(data.same));
    const loaded = await loadIssueRevision({ ...request, issueNumber: 12 }, fake);
    expect(loaded.sourceIssueNumber).toBe(12);
    expect(loaded.reviewIssueNumber).toBe(12);
    expect(loaded.draftNumber).toBe(2);
    expect(loaded.currentSubmissionMatches).toBe(true);
    expect(text(loaded.sourceBytes)).toBe(data.source);
    expect(text(loaded.revisionBytes)).toBe(data.revision);
    expect(fake).toHaveBeenCalledTimes(1);
  });

  it("loads the replacement revision without requiring a history archive", async () => {
    const data = await sameIssueFixture();
    const newSource = JSON.stringify({ ...JSON.parse(data.source), round: 2 });
    const newRevision = JSON.stringify({
      ...JSON.parse(data.revision),
      round: 2,
      sourceSubmissionId: await sha(newSource),
      findings: [{ id: "new", text: "New finding", target: { kind: "map" } }]
    });
    const body = data.same.body
      .replaceAll(b64(data.source), b64(newSource))
      .replace(b64(data.revision), b64(newRevision))
      .replace(
        `revision-sha256:${await sha(data.revision)}`,
        `revision-sha256:${await sha(newRevision)}`
      )
      .replace("## AI review — draft 2", "## AI review — draft 3")
      .replace("<!-- georef-ai-draft-number:2 -->", "<!-- georef-ai-draft-number:3 -->");
    const fake = stub(Response.json({ ...data.same, body }));
    const loaded = await loadIssueRevision({ ...request, issueNumber: 12 }, fake);
    expect(loaded.draftNumber).toBe(3);
    expect(loaded.currentSubmissionMatches).toBe(true);
    expect(text(loaded.sourceBytes)).toBe(newSource);
    expect(text(loaded.revisionBytes)).toBe(newRevision);
    expect(fake).toHaveBeenCalledTimes(1);
  });

  it("uses the embedded snapshot after the current submission changes", async () => {
    const data = await sameIssueFixture();
    const changedCurrent = data.same.body.replace(
      b64(data.source),
      b64(data.source.replace("Vérifier", "A later submission"))
    );
    const loaded = await loadIssueRevision(
      { ...request, issueNumber: 12 },
      stub(Response.json({ ...data.same, body: changedCurrent }))
    );
    expect(text(loaded.sourceBytes)).toBe(data.source);
    expect(loaded.currentSubmissionMatches).toBe(false);
  });

  it("marks a draft stale if the current submission is absent or malformed", async () => {
    const data = await sameIssueFixture();
    for (const body of [
      data.same.body.replace("<!-- georef-review-submission:start -->", ""),
      data.same.body.replace(b64(data.source), "invalid!")
    ]) {
      const loaded = await loadIssueRevision(
        { ...request, issueNumber: 12 },
        stub(Response.json({ ...data.same, body }))
      );
      expect(loaded.currentSubmissionMatches).toBe(false);
      expect(text(loaded.sourceBytes)).toBe(data.source);
    }
  });

  it("refuses same-Issue drafts with tampered snapshots or ambiguous numbering", async () => {
    const data = await sameIssueFixture();
    const sourceBlock = `<!-- georef-ai-draft-source-base64:start -->\n${b64(data.source)}\n<!-- georef-ai-draft-source-base64:end -->`;
    const alteredSource = data.same.body.replace(
      sourceBlock,
      sourceBlock.replace(b64(data.source), b64(data.source.replace("Vérifier", "Tampered")))
    );
    await expect(
      loadIssueRevision(
        { ...request, issueNumber: 12 },
        stub(Response.json({ ...data.same, body: alteredSource }))
      )
    ).rejects.toThrow("no longer matches");
    for (const badBody of [
      data.same.body.replace(
        "<!-- georef-ai-draft-number:2 -->",
        "<!-- georef-ai-draft-number:0 -->"
      ),
      data.same.body + "\n<!-- georef-ai-draft-number:3 -->",
      data.same.body.replace("<!-- georef-ai-drafts:start -->", "<!-- georef-ai-drafts:broken -->")
    ]) {
      await expect(
        loadIssueRevision(
          { ...request, issueNumber: 12 },
          stub(Response.json({ ...data.same, body: badBody }))
        )
      ).rejects.toThrow();
    }
  });

  it("finds a unique linked follow-up from the source Issue and verifies its exact submission", async () => {
    const data = await fixture();
    const source = {
      ...data.original,
      body: data.original.body + "\n[Review](https://github.com/owner/maps/issues/20)"
    };
    const fake = stub(Response.json(source), Response.json(data.followup));
    const loaded = await loadIssueRevision({ ...request, issueNumber: 12 }, fake);
    expect(loaded.sourceIssueNumber).toBe(12);
    expect(loaded.reviewIssueNumber).toBe(20);
    expect(text(loaded.revisionBytes)).toBe(data.revision);
    expect(fake.mock.calls.map(([url]) => url)).toEqual([
      "https://api.github.com/repos/owner/maps/issues/12",
      "https://api.github.com/repos/owner/maps/issues/20"
    ]);
  });

  it("rejects ambiguous links and ignores links to other repositories", async () => {
    const data = await fixture();
    const cases = [
      "https://github.com/owner/maps/issues/20 https://github.com/owner/maps/issues/21",
      "https://github.com/other/maps/issues/20",
      "https://github.com/owner/maps/issues/12"
    ];
    for (const links of cases) {
      const fake = stub(
        Response.json({ ...data.original, body: data.original.body + "\n" + links })
      );
      await expect(loadIssueRevision({ ...request, issueNumber: 12 }, fake)).rejects.toThrow(
        "missing or ambiguous"
      );
      expect(fake).toHaveBeenCalledTimes(1);
    }
  });

  it("rejects a linked revision referencing a different source or a changed source draft", async () => {
    const data = await fixture();
    const body = data.original.body + "\nhttps://github.com/owner/maps/issues/20";
    const badFollowup = {
      ...data.followup,
      body: data.followup.body.replace("source-issue:12", "source-issue:13")
    };
    await expect(
      loadIssueRevision(
        { ...request, issueNumber: 12 },
        stub(Response.json({ ...data.original, body }), Response.json(badFollowup))
      )
    ).rejects.toThrow("does not reference");
    const changed = body.replace(b64(data.source), b64(data.source.replace("Vérifier", "Changed")));
    await expect(
      loadIssueRevision(
        { ...request, issueNumber: 12 },
        stub(Response.json({ ...data.original, body: changed }), Response.json(data.followup))
      )
    ).rejects.toThrow("no longer matches");
  });

  it("does not fall back from malformed revision markers to a linked Issue", async () => {
    const data = await fixture();
    const fake = stub(
      Response.json({
        ...data.original,
        body:
          data.original.body +
          "\n<!-- georef-ai-revision-bundle:bogus -->\nhttps://github.com/owner/maps/issues/20"
      })
    );
    await expect(loadIssueRevision({ ...request, issueNumber: 12 }, fake)).rejects.toThrow();
    expect(fake).toHaveBeenCalledTimes(1);
  });

  it("loads a public review without transmitting an authorization header", async () => {
    const data = await fixture();
    const fake = stub(Response.json(data.followup), Response.json(data.original));
    const loaded = await loadIssueRevision(publicRequest, fake);
    expect(text(loaded.revisionBytes)).toBe(data.revision);
    expect(fake).toHaveBeenCalledTimes(2);
    expect(
      fake.mock.calls.every(
        ([, options]) => !("Authorization" in (options?.headers as Record<string, string>))
      )
    ).toBe(true);
  });

  it("reports an inaccessible private issue without exposing a provider response", async () => {
    const fake = stub(new Response("sensitive details", { status: 404 }));
    await expect(loadIssueRevision(publicRequest, fake)).rejects.toThrow(
      "GitHub could not provide the requested Issue"
    );
    expect(fake).toHaveBeenCalledTimes(1);
  });

  it("rejects an invalid supplied token instead of silently omitting it", async () => {
    const fake = stub();
    await expect(loadIssueRevision({ ...request, token: "bad" }, fake)).rejects.toThrow();
    expect(fake).not.toHaveBeenCalled();
  });

  it("retrieves exact UTF-8 JSON bytes from a closed source Issue using fixed GET requests", async () => {
    const data = await fixture();
    const fake = stub(Response.json(data.followup), Response.json(data.original));
    const loaded = await loadIssueRevision(request, fake);
    expect(text(loaded.sourceBytes)).toBe(data.source);
    expect(text(loaded.revisionBytes)).toBe(data.revision);
    expect(loaded.sourceIssueNumber).toBe(12);
    expect(fake).toHaveBeenCalledTimes(2);
    expect(fake.mock.calls.map(([url]) => url)).toEqual([
      "https://api.github.com/repos/owner/maps/issues/20",
      "https://api.github.com/repos/owner/maps/issues/12"
    ]);
    expect(
      fake.mock.calls.every(
        ([, options]) => options?.method === "GET" && options.redirect === "error"
      )
    ).toBe(true);
    expect(
      fake.mock.calls.every(
        ([, options]) =>
          (options?.headers as Record<string, string>).Authorization === `Bearer ${token}`
      )
    ).toBe(true);
  });

  it("rejects duplicate and malformed markers before requesting the source", async () => {
    const data = await fixture();
    for (const extra of [
      "\n<!-- georef-ai-revision-bundle:start -->",
      "\n<!-- GEOREF-AI-REVISION-BUNDLE:bogus -->",
      "\n<!-- georef-ai-revision-json-base64:end -->"
    ]) {
      const fake = stub(Response.json({ ...data.followup, body: data.followup.body + extra }));
      await expect(loadIssueRevision(request, fake)).rejects.toThrow();
      expect(fake).toHaveBeenCalledTimes(1);
    }
  });

  it("refuses a mismatched map, repository, pull request or invalid selection", async () => {
    const data = await fixture();
    for (const issue of [
      { ...data.followup, body: data.followup.body.replace("kentwood-map", "other-map") },
      { ...data.followup, repository_url: "https://api.github.com/repos/other/maps" },
      { ...data.followup, pull_request: {} }
    ]) {
      const fake = stub(Response.json(issue));
      await expect(loadIssueRevision(request, fake)).rejects.toThrow();
      expect(fake).toHaveBeenCalledTimes(1);
    }
    const fake = stub();
    await expect(
      loadIssueRevision({ ...request, repository: "owner/../other" }, fake)
    ).rejects.toThrow();
    expect(fake).not.toHaveBeenCalled();
  });

  it("refuses to use a changed original submission even if both Issues exist", async () => {
    const data = await fixture();
    const changed = data.original.body.replace(
      b64(data.source),
      b64(data.source.replace("Vérifier", "Changed"))
    );
    const fake = stub(
      Response.json(data.followup),
      Response.json({ ...data.original, body: changed })
    );
    await expect(loadIssueRevision(request, fake)).rejects.toThrow("no longer matches");
  });

  it("refuses modified revision bytes, oversized responses and non-success responses", async () => {
    const data = await fixture();
    const tampered = data.followup.body.replace(
      b64(data.revision),
      b64(data.revision.replace("Vérifier", "Changed"))
    );
    await expect(
      loadIssueRevision(request, stub(Response.json({ ...data.followup, body: tampered })))
    ).rejects.toThrow("recorded identity");
    await expect(
      loadIssueRevision(request, stub(new Response("x".repeat(600000))))
    ).rejects.toThrow("could not provide");
    await expect(
      loadIssueRevision(request, stub(new Response("secret provider body", { status: 403 })))
    ).rejects.toThrow("could not provide");
  });
});
