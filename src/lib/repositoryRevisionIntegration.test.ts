import { describe, expect, it, vi } from "vitest";
import { loadIssueRevision } from "./issueRevisionLoader";

const encoder = new TextEncoder();
const b64 = (value: string) => btoa(String.fromCharCode(...encoder.encode(value)));

async function sha(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function file(text: string) {
  return Response.json({
    type: "file",
    sha: "a".repeat(40),
    encoding: "base64",
    size: encoder.encode(text).length,
    content: b64(text)
  });
}

async function fixture(initial = false) {
  const source = JSON.stringify({
    format: "map-georeference-review-submission",
    version: "1.0",
    status: "draft",
    ...(initial ? { origin: "codex-initial-context" } : {}),
    mapId: "kentwood-map",
    issueNumber: 12,
    round: 2,
    notes: "Review this intersection — vérifiez"
  });
  const revision = JSON.stringify({
    format: "map-georeference-ai-revision",
    version: "1.0",
    status: "draft",
    mapId: "kentwood-map",
    round: 2,
    sourceSubmissionId: await sha(source)
  });
  const draft = JSON.stringify({
    format: "map-georeference-ai-draft-bundle",
    version: "1.0",
    mapId: "kentwood-map",
    issueNumber: 12,
    draftNumber: 2,
    sourceBase64: b64(source),
    revisionBase64: b64(revision)
  });
  const issue = {
    number: 12,
    state: "open",
    title: "Map intake: kentwood-map",
    body: "Existing issue notes",
    repository_url: "https://api.github.com/repos/owner/maps"
  };
  return { source, revision, draft, issue };
}

describe("repository review file integration", () => {
  it("loads exact AI bytes using the fixed GitHub paths and marks them stale after a later submission", async () => {
    const data = await fixture();
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/issues/12")) return Response.json(data.issue);
      if (url.endsWith("/branches/georeference-review-data")) return Response.json({});
      if (url.includes("/ai-draft.json?")) return file(data.draft);
      if (url.includes("/submission.json?"))
        return file(data.source.replace("intersection", "road"));
      throw new Error(`Unexpected API path: ${url}`);
    });
    const loaded = await loadIssueRevision(
      { repository: "owner/maps", mapId: "kentwood-map", issueNumber: 12 },
      fetcher
    );
    expect(new TextDecoder().decode(loaded.sourceBytes)).toBe(data.source);
    expect(new TextDecoder().decode(loaded.revisionBytes)).toBe(data.revision);
    expect(loaded.currentSubmissionMatches).toBe(false);
    expect(
      fetcher.mock.calls.every(([url]) => String(url).startsWith("https://api.github.com/"))
    ).toBe(true);
  });

  it("does not fall back to Issue data when a repository draft is malformed", async () => {
    const data = await fixture();
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/issues/12")) return Response.json(data.issue);
      if (url.endsWith("/branches/georeference-review-data")) return Response.json({});
      if (url.includes("/ai-draft.json?")) return file("invalid json");
      if (url.includes("/submission.json?")) return file(data.source);
      throw new Error(`Unexpected API path: ${url}`);
    });
    await expect(
      loadIssueRevision(
        { repository: "owner/maps", mapId: "kentwood-map", issueNumber: 12 },
        fetcher
      )
    ).rejects.toThrow("not valid JSON");
  });

  it("shows an initial draft as current without a human submission, then marks it stale", async () => {
    const data = await fixture(true);
    let humanSubmission: string | undefined;
    let branchLookups = 0;
    let inaccessibleAfterDraft = false;
    let body = data.issue.body;
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/issues/12")) return Response.json({ ...data.issue, body });
      if (url.endsWith("/branches/georeference-review-data")) {
        branchLookups++;
        if (inaccessibleAfterDraft && branchLookups % 2 === 0)
          return new Response(null, { status: 404 });
        return Response.json({});
      }
      if (url.includes("/ai-draft.json?")) return file(data.draft);
      if (url.includes("/submission.json?"))
        return humanSubmission ? file(humanSubmission) : new Response(null, { status: 404 });
      throw new Error(`Unexpected API path: ${url}`);
    });
    const request = { repository: "owner/maps", mapId: "kentwood-map", issueNumber: 12 };
    expect((await loadIssueRevision(request, fetcher)).currentSubmissionMatches).toBe(true);
    humanSubmission = JSON.stringify({ ...JSON.parse(data.source), origin: undefined, round: 3 });
    expect((await loadIssueRevision(request, fetcher)).currentSubmissionMatches).toBe(false);
    humanSubmission = undefined;
    const legacySection = (value: string) =>
      `<!-- georef-review-submission:start -->\n<!-- georef-review-submission-json-base64:start -->\n${b64(value)}\n<!-- georef-review-submission-json-base64:end -->\n<!-- georef-review-submission:end -->`;
    body = legacySection(data.source);
    expect((await loadIssueRevision(request, fetcher)).currentSubmissionMatches).toBe(true);
    body = legacySection(
      JSON.stringify({ ...JSON.parse(data.source), origin: undefined, round: 3 })
    );
    expect((await loadIssueRevision(request, fetcher)).currentSubmissionMatches).toBe(false);
    // A malformed legacy submission is not evidence that no human work exists.
    body = "<!-- georef-review-submission:start -->";
    expect((await loadIssueRevision(request, fetcher)).currentSubmissionMatches).toBe(false);
    body = data.issue.body;
    inaccessibleAfterDraft = true;
    expect((await loadIssueRevision(request, fetcher)).currentSubmissionMatches).toBe(false);
  });

  it("does not call a non-initial draft current when its submission file is missing", async () => {
    const data = await fixture();
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/issues/12")) return Response.json(data.issue);
      if (url.endsWith("/branches/georeference-review-data")) return Response.json({});
      if (url.includes("/ai-draft.json?")) return file(data.draft);
      if (url.includes("/submission.json?")) return new Response(null, { status: 404 });
      throw new Error(`Unexpected API path: ${url}`);
    });
    expect(
      (
        await loadIssueRevision(
          { repository: "owner/maps", mapId: "kentwood-map", issueNumber: 12 },
          fetcher
        )
      ).currentSubmissionMatches
    ).toBe(false);
  });
});
