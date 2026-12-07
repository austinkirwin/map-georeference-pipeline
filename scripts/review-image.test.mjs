/* global Response */
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { retrieveRepositoryReviewImage } from "../server/review-image.mjs";

const image = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
const checksum = createHash("sha256").update(image).digest("hex");
const input = {
  repository: "owner/repo",
  mapId: "sample-map",
  commitSha: "a".repeat(40),
  expectedSha256: checksum,
  githubToken: "fake-token"
};
const manifest = { id: "sample-map", reviewImage: "review-copy.png" };
const fakeFetch = (doc = manifest, bytes = image) =>
  vi
    .fn()
    .mockResolvedValueOnce(new Response(JSON.stringify(doc)))
    .mockResolvedValueOnce(new Response(bytes));

describe("repository review image retrieval", () => {
  it("retrieves bounded raw files from the pinned commit and verifies the image", async () => {
    const fetchImplementation = fakeFetch();
    const result = await retrieveRepositoryReviewImage({ ...input, fetchImplementation });
    expect(result.bytes).toEqual(image);
    expect(result.sha256).toBe(checksum);
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
    for (const [url, options] of fetchImplementation.mock.calls) {
      expect(url).toMatch(
        /^https:\/\/api\.github\.com\/repos\/owner\/repo\/contents\/maps\/inbox\/sample-map\//
      );
      expect(url).toContain(`?ref=${input.commitSha}`);
      expect(options.redirect).toBe("error");
      expect(options.headers.Accept).toBe("application/vnd.github.raw+json");
    }
  });

  it("does not follow unsafe manifest paths or requests with missing immutable identity", async () => {
    for (const bad of ["../secret.png", "https://evil.example/map.png", "map.tif"]) {
      const fetchImplementation = fakeFetch({ ...manifest, reviewImage: bad });
      await expect(
        retrieveRepositoryReviewImage({ ...input, fetchImplementation })
      ).rejects.toThrow("manifest");
      expect(fetchImplementation).toHaveBeenCalledTimes(1);
    }
    const fetchImplementation = fakeFetch();
    await expect(
      retrieveRepositoryReviewImage({ ...input, commitSha: "main", fetchImplementation })
    ).rejects.toThrow();
    await expect(
      retrieveRepositoryReviewImage({ ...input, expectedSha256: "", fetchImplementation })
    ).rejects.toThrow();
    for (const repository of ["../repo", "owner/..", "./repo"]) {
      await expect(
        retrieveRepositoryReviewImage({ ...input, repository, fetchImplementation })
      ).rejects.toThrow();
    }
    expect(fetchImplementation).not.toHaveBeenCalled();
  });

  it("rejects an incorrect checksum, wrong type, oversized response, and network failure", async () => {
    await expect(
      retrieveRepositoryReviewImage({
        ...input,
        expectedSha256: "0".repeat(64),
        fetchImplementation: fakeFetch()
      })
    ).rejects.toThrow("checksum");
    await expect(
      retrieveRepositoryReviewImage({
        ...input,
        fetchImplementation: fakeFetch(manifest, Buffer.from("not a PNG"))
      })
    ).rejects.toThrow("format");
    const oversized = fakeFetch();
    oversized
      .mockReset()
      .mockResolvedValueOnce(new Response(JSON.stringify(manifest)))
      .mockResolvedValueOnce(
        new Response("x", { headers: { "content-length": String(6 * 1024 * 1024) } })
      );
    await expect(
      retrieveRepositoryReviewImage({ ...input, fetchImplementation: oversized })
    ).rejects.toThrow("large");
    await expect(
      retrieveRepositoryReviewImage({
        ...input,
        fetchImplementation: vi.fn().mockRejectedValue(new Error("fake-token"))
      })
    ).rejects.toThrow("manifest could not be verified");
  });
});
