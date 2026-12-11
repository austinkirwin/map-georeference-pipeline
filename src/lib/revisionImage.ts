const MAX_IMAGE_BYTES = 50 * 1024 * 1024;

interface Dimensions {
  width: number;
  height: number;
}

function supportedImageType(bytes: Uint8Array): "image/png" | "image/jpeg" | "image/webp" {
  if (
    bytes.length >= 8 &&
    [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)
  )
    return "image/png";
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)
    return "image/jpeg";
  if (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.slice(8, 12)) === "WEBP"
  )
    return "image/webp";
  throw new Error("The review image must be PNG, JPEG, or WebP.");
}

async function decodedDimensions(image: Blob): Promise<Dimensions> {
  const url = URL.createObjectURL(image);
  try {
    return await new Promise((resolve, reject) => {
      const element = new Image();
      const timer = window.setTimeout(() => {
        element.onload = null;
        element.onerror = null;
        element.src = "";
        reject(new Error("The review image could not be decoded."));
      }, 30000);
      element.onload = () => {
        window.clearTimeout(timer);
        resolve({ width: element.naturalWidth, height: element.naturalHeight });
      };
      element.onerror = () => {
        window.clearTimeout(timer);
        reject(new Error("The review image could not be decoded."));
      };
      element.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Fetch only same-origin or local-blob image bytes, enforce a size limit,
 * verify format and decoded dimensions, then hash the exact bytes. */
export async function readRevisionImage(
  imageUrl: string,
  baseHref: string,
  expected: Dimensions,
  fetchImplementation: typeof fetch = fetch,
  dimensions: (image: Blob) => Promise<Dimensions> = decodedDimensions
): Promise<{ image: Blob; sha256: string }> {
  const base = new URL(baseHref);
  const target = new URL(imageUrl, base);
  if (
    !["http:", "https:", "blob:"].includes(target.protocol) ||
    target.origin !== base.origin ||
    target.username ||
    target.password
  )
    throw new Error("The review image must be local or from this site.");
  if (!window.crypto?.subtle) throw new Error("This browser cannot verify SHA-256 checksums.");
  const response = await fetchImplementation(target.href, {
    credentials: "same-origin",
    redirect: "error",
    signal: AbortSignal.timeout(60000)
  });
  if (!response.ok || !response.body)
    throw new Error("The current review image could not be read.");
  const declared = response.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_IMAGE_BYTES)) {
    await response.body.cancel().catch(() => undefined);
    throw new Error("The review image exceeds the 50 MiB limit.");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_IMAGE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new Error("The review image exceeds the 50 MiB limit.");
      }
      chunks.push(new Uint8Array(value));
    }
  } finally {
    reader.releaseLock();
  }
  if (!total) throw new Error("The review image is empty.");
  const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
  const image = new Blob([bytes], { type: supportedImageType(bytes) });
  const actual = await dimensions(image);
  if (actual.width !== expected.width || actual.height !== expected.height)
    throw new Error("The decoded image dimensions do not match this map.");
  const hash = await window.crypto.subtle.digest("SHA-256", bytes);
  const sha256 = Array.from(new Uint8Array(hash), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
  return { image, sha256 };
}
