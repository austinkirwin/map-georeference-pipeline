import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";

const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const MAP_ID = /^[a-z0-9][a-z0-9-]{1,80}$/;
const COMMIT = /^[a-f0-9]{40}$/i;
const SHA256 = /^[a-f0-9]{64}$/i;
const IMAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(?:png|jpe?g|webp)$/i;

async function readBounded(response, maximum) {
  const length = response.headers.get("content-length");
  if (length && (!/^\d+$/.test(length) || Number(length) > maximum))
    throw new Error("Image source is too large.");
  if (!response.body) throw new Error("Image source is empty.");
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maximum) {
        await reader.cancel();
        throw new Error("Image source is too large.");
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

function validImage(bytes, name) {
  const lower = name.toLowerCase();
  if (lower.endsWith(".png"))
    return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg"))
    return bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  return (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP"
  );
}

/**
 * Read the exact repository review copy at a trusted immutable commit.
 * The caller must authorize the user, verify the Issue-to-map association and
 * obtain commitSha from trusted server-side state before calling. The token is
 * server-side and no URL or token from a map manifest is followed.
 */
export async function retrieveRepositoryReviewImage({
  repository,
  mapId,
  commitSha,
  expectedSha256,
  githubToken,
  fetchImplementation = globalThis.fetch
}) {
  if (
    typeof repository !== "string" ||
    !REPOSITORY.test(repository) ||
    typeof mapId !== "string" ||
    !MAP_ID.test(mapId) ||
    typeof commitSha !== "string" ||
    !COMMIT.test(commitSha) ||
    typeof expectedSha256 !== "string" ||
    !SHA256.test(expectedSha256) ||
    typeof githubToken !== "string" ||
    !githubToken.trim() ||
    typeof fetchImplementation !== "function"
  )
    throw new Error("Review image access is not configured.");
  const [owner, repo] = repository.split("/");
  if ([owner, repo].some((part) => part === "." || part === "..")) {
    throw new Error("Review image access is not configured.");
  }
  async function get(name, maxBytes) {
    const path = ["repos", owner, repo, "contents", "maps", "inbox", mapId, name]
      .map(encodeURIComponent)
      .join("/");
    let response;
    try {
      response = await fetchImplementation(`https://api.github.com/${path}?ref=${commitSha}`, {
        headers: {
          Accept: "application/vnd.github.raw+json",
          Authorization: `Bearer ${githubToken}`,
          "X-GitHub-Api-Version": "2022-11-28"
        },
        redirect: "error",
        signal: globalThis.AbortSignal.timeout(15000)
      });
    } catch {
      throw new Error("Review image source could not be reached.");
    }
    if (!response.ok) throw new Error("Review image source could not be read.");
    return readBounded(response, maxBytes);
  }
  let manifest;
  try {
    manifest = JSON.parse((await get("map.json", MAX_MANIFEST_BYTES)).toString("utf8"));
  } catch {
    throw new Error("Review image manifest could not be verified.");
  }
  if (
    !manifest ||
    typeof manifest !== "object" ||
    Array.isArray(manifest) ||
    manifest.id !== mapId ||
    typeof manifest.reviewImage !== "string" ||
    !IMAGE_NAME.test(manifest.reviewImage)
  )
    throw new Error("Review image manifest could not be verified.");
  const bytes = await get(manifest.reviewImage, MAX_IMAGE_BYTES);
  if (!validImage(bytes, manifest.reviewImage)) throw new Error("Review image format is invalid.");
  const actualSha256 = createHash("sha256").update(bytes).digest("hex");
  if (actualSha256 !== expectedSha256.toLowerCase())
    throw new Error("Review image checksum does not match.");
  return { bytes, sha256: actualSha256, commitSha: commitSha.toLowerCase() };
}
