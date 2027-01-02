import { Buffer } from "node:buffer";
import { describe, expect, it, vi } from "vitest";
import {
  MAX_SUBMISSION_BYTES,
  reviewDropboxPath,
  submitReviewToDropbox,
  validateReviewSubmission
} from "./dropbox-review-submit.mjs";

const draft = {
  format: "map-georeference-review-submission",
  version: "1.0",
  status: "draft",
  mapId: "sample-map",
  issueNumber: 3,
  round: 2,
  createdAt: "2026-12-01T12:00:00.000Z",
  image: { kind: "repository-review-copy", sha256: null, note: "image not included" },
  pointData: {
    format: "map-georeference-point-data",
    status: "draft",
    map: { id: "sample-map" },
    controlPoints: []
  }
};
const bytes = (value = draft) => Buffer.from(JSON.stringify(value));

describe("Dropbox review submission", () => {
  it("validates reciprocal pin links and requires the two copies to agree", () => {
    const plain = [
      { id: "one", historicPixel: { x: 1, y: 2 }, comment: "First" },
      { id: "two", historicPixel: { x: 3, y: 4 }, comment: "Second" }
    ];
    const linked = [
      { ...plain[0], linkedPinIds: ["two"] },
      { ...plain[1], linkedPinIds: ["one"] }
    ];
    const review = {
      ...draft,
      suggestionPins: linked,
      pointData: {
        ...draft.pointData,
        map: { id: "sample-map", widthPx: 100, heightPx: 100 },
        suggestionPins: linked
      }
    };
    expect(() => validateReviewSubmission(bytes(review))).not.toThrow();
    expect(() =>
      validateReviewSubmission(
        bytes({ ...review, pointData: { ...review.pointData, suggestionPins: plain } })
      )
    ).toThrow();
    expect(() =>
      validateReviewSubmission(bytes({ ...review, suggestionPins: [linked[0], plain[1]] }))
    ).toThrow();
    expect(() =>
      validateReviewSubmission(
        bytes({
          ...review,
          suggestionPins: [{ ...linked[0], linkedPinIds: ["missing"] }, linked[1]]
        })
      )
    ).toThrow();
  });
  it("validates a draft with an optional image checksum and preserves the original bytes", async () => {
    const fetchImplementation = vi.fn();
    const result = await submitReviewToDropbox({
      bytes: bytes(),
      fetchImplementation,
      dryRun: true
    });
    expect(result.path).toMatch(/^\/review-submissions\/sample-map\/round-2-[a-f0-9]{64}\.json$/);
    expect(fetchImplementation).not.toHaveBeenCalled();
  });

  it("accepts only a boolean AI point request and defaults older drafts to false", () => {
    expect(validateReviewSubmission(bytes()).requestAiControlPoints).toBe(false);
    expect(
      validateReviewSubmission(bytes({ ...draft, requestAiControlPoints: false }))
        .requestAiControlPoints
    ).toBe(false);
    expect(
      validateReviewSubmission(bytes({ ...draft, requestAiControlPoints: true }))
        .requestAiControlPoints
    ).toBe(true);
    for (const value of ["true", 1, null, {}])
      expect(() =>
        validateReviewSubmission(bytes({ ...draft, requestAiControlPoints: value }))
      ).toThrow();
  });

  it("rejects malformed, oversized, wrong-status and mismatched drafts before network calls", async () => {
    for (const value of [
      { ...draft, mapId: "../intake" },
      { ...draft, issueNumber: 0 },
      { ...draft, round: -1 },
      { ...draft, status: "approved" },
      { ...draft, pointData: { ...draft.pointData, map: { id: "other" } } },
      { ...draft, image: { kind: "local-review-copy", sha256: "invalid" } }
    ]) {
      const fetchImplementation = vi.fn();
      await expect(
        submitReviewToDropbox({ bytes: bytes(value), fetchImplementation, dryRun: true })
      ).rejects.toThrow();
      expect(fetchImplementation).not.toHaveBeenCalled();
    }
    expect(() => validateReviewSubmission(Buffer.from("not json"))).toThrow("valid JSON");
    expect(() => validateReviewSubmission(Buffer.alloc(MAX_SUBMISSION_BYTES + 1))).toThrow("1 MiB");
  });

  it("validates pin locations, comments and consistent copies against the source image", () => {
    const pin = { id: "note-1", historicPixel: { x: 25, y: 75 }, comment: "Check this road." };
    const withPins = {
      ...draft,
      suggestionPins: [pin],
      pointData: {
        ...draft.pointData,
        map: { id: "sample-map", widthPx: 100, heightPx: 100 },
        suggestionPins: [pin]
      }
    };
    expect(validateReviewSubmission(bytes(withPins))).toMatchObject({ mapId: "sample-map" });
    const localPin = { ...pin, requestLocalWarp: true };
    const localReview = {
      ...withPins,
      suggestionPins: [localPin],
      pointData: { ...withPins.pointData, suggestionPins: [localPin] }
    };
    expect(() => validateReviewSubmission(bytes(localReview))).not.toThrow();
    expect(() =>
      validateReviewSubmission(bytes({ ...localReview, pointData: withPins.pointData }))
    ).toThrow();
    expect(() =>
      validateReviewSubmission(
        bytes({ ...withPins, suggestionPins: [{ ...pin, requestLocalWarp: "true" }] })
      )
    ).toThrow();
    expect(() =>
      validateReviewSubmission(
        bytes({ ...withPins, suggestionPins: [{ ...pin, scope: "map", requestLocalWarp: true }] })
      )
    ).toThrow();
    const mapPin = { ...pin, scope: "map" };
    const mapReview = {
      ...withPins,
      suggestionPins: [mapPin],
      pointData: { ...withPins.pointData, suggestionPins: [mapPin] }
    };
    expect(() => validateReviewSubmission(bytes(mapReview))).not.toThrow();
    expect(() =>
      validateReviewSubmission(bytes({ ...mapReview, pointData: withPins.pointData }))
    ).toThrow();
    expect(() =>
      validateReviewSubmission(bytes({ ...withPins, suggestionPins: [{ ...pin, scope: "other" }] }))
    ).toThrow();
    expect(() =>
      validateReviewSubmission(bytes({ ...withPins, suggestionPins: [{ ...pin, scope: "area" }] }))
    ).not.toThrow();
    for (const invalid of [
      { ...withPins, suggestionPins: [{ ...pin, historicPixel: { x: 101, y: 75 } }] },
      { ...withPins, suggestionPins: [{ ...pin, comment: " " }] },
      { ...withPins, suggestionPins: [{ ...pin, id: "../bad" }] },
      { ...withPins, suggestionPins: [pin, pin] },
      { ...withPins, suggestionPins: [{ ...pin, comment: "different" }] },
      { ...withPins, suggestionPins: Array.from({ length: 101 }, () => pin) }
    ])
      expect(() => validateReviewSubmission(bytes(invalid))).toThrow();
    expect(() => validateReviewSubmission(bytes(draft))).not.toThrow();
  });

  it("rejects folder traversal or a configured intake overlapping the review output", () => {
    const submission = validateReviewSubmission(bytes());
    const path = (reviewRoot, intakeRoot) =>
      reviewDropboxPath({ submission, bytes: bytes(), reviewRoot, intakeRoot });
    expect(() => path("/intake/review", "/intake")).toThrow();
    expect(() => path("/review-submissions/../intake", "/intake")).toThrow();
    expect(() => path("/review-submissions", "/review-submissions/subdir")).toThrow();
    expect(path("/review-submissions/team", "/intake")).toContain(
      "/review-submissions/team/sample-map/"
    );
  });

  it("uses a refresh token and Dropbox add-only upload with no automatic renaming", async () => {
    const fetchImplementation = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: "short-lived" }) })
      .mockResolvedValueOnce({ ok: true });
    const original = bytes();
    const result = await submitReviewToDropbox({
      bytes: original,
      appKey: "key",
      appSecret: "secret",
      refreshToken: "refresh",
      fetchImplementation
    });
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
    const [url, options] = fetchImplementation.mock.calls[1];
    expect(url).toBe("https://content.dropboxapi.com/2/files/upload");
    expect(options.body).toBe(original);
    expect(options.headers.Authorization).toBe("Bearer short-lived");
    expect(JSON.parse(options.headers["Dropbox-API-Arg"])).toMatchObject({
      path: result.path,
      mode: { ".tag": "add" },
      autorename: false,
      strict_conflict: true
    });
  });

  it("fails safely on Dropbox conflict without retrying or leaking remote errors", async () => {
    const fetchImplementation = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: "short-lived" }) })
      .mockResolvedValueOnce({ ok: false, status: 409 });
    await expect(
      submitReviewToDropbox({
        bytes: bytes(),
        appKey: "key",
        appSecret: "secret",
        refreshToken: "refresh",
        fetchImplementation
      })
    ).rejects.toThrow("HTTP 409");
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
  });
});
