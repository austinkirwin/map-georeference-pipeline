import { Buffer } from "node:buffer";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const idPattern = /^[a-z0-9][a-z0-9-]{1,80}$/;
const imagePattern = /^review-copy\.(png|jpe?g|webp)$/i;
const maxImageBytes = 8 * 1024 * 1024;

function dimensions(bytes, name) {
  const ext = extname(name).toLowerCase();
  if (
    ext === ".png" &&
    bytes.length >= 24 &&
    bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) &&
    bytes.subarray(12, 16).toString() === "IHDR"
  ) {
    return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  }
  if (
    (ext === ".jpg" || ext === ".jpeg") &&
    bytes.length >= 4 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8
  ) {
    let i = 2;
    while (i + 4 <= bytes.length) {
      if (bytes[i++] !== 0xff) break;
      while (i < bytes.length && bytes[i] === 0xff) i++;
      const marker = bytes[i++];
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (i + 2 > bytes.length) break;
      const size = bytes.readUInt16BE(i);
      if (size < 2 || i + size > bytes.length) break;
      if (marker === 0xe1 && size >= 8 && bytes.toString("binary", i + 2, i + 8) === "Exif\0\0")
        throw new Error(
          "JPEG contains EXIF metadata; normalize its orientation and remove EXIF before uploading."
        );
      if (
        [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(
          marker
        ) &&
        size >= 7
      )
        return [bytes.readUInt16BE(i + 5), bytes.readUInt16BE(i + 3)];
      i += size;
    }
  }
  if (
    ext === ".webp" &&
    bytes.length >= 30 &&
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP"
  ) {
    const chunk = bytes.toString("ascii", 12, 16);
    if (chunk === "VP8X") return [1 + bytes.readUIntLE(24, 3), 1 + bytes.readUIntLE(27, 3)];
    if (chunk === "VP8 " && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a)
      return [bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff];
    if (chunk === "VP8L" && bytes[20] === 0x2f) {
      const bits = bytes.readUInt32LE(21);
      return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
    }
  }
  throw new Error("Image format or dimensions could not be verified.");
}

function text(value, fallback, field) {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !value.trim() || value.length > 2000)
    throw new Error(`${field} must be a non-empty string of at most 2000 characters.`);
  return value.trim();
}

export function createImageMapManifest({ id, imageName, imageBytes, metadata = {} }) {
  if (!idPattern.test(id)) throw new Error("Invalid map ID.");
  if (!imagePattern.test(imageName))
    throw new Error(
      "The review image must be named review-copy.png, review-copy.jpg, review-copy.jpeg, or review-copy.webp."
    );
  if (!Buffer.isBuffer(imageBytes) || !imageBytes.length || imageBytes.length > maxImageBytes)
    throw new Error("The review image must be at most 8 MiB.");
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata))
    throw new Error("intake.json must contain an object.");
  const [widthPx, heightPx] = dimensions(imageBytes, imageName);
  if (
    !widthPx ||
    !heightPx ||
    widthPx > 100000 ||
    heightPx > 100000 ||
    widthPx * heightPx > 100_000_000
  )
    throw new Error("Invalid image dimensions or more than 100 million pixels.");
  const source = metadata.source === undefined ? {} : metadata.source;
  if (!source || typeof source !== "object" || Array.isArray(source))
    throw new Error("source must be an object.");
  let modernMapView;
  if (metadata.modernMapView !== undefined) {
    const view = metadata.modernMapView;
    if (
      !view ||
      typeof view !== "object" ||
      Array.isArray(view) ||
      !Number.isFinite(view.longitude) ||
      !Number.isFinite(view.latitude) ||
      !Number.isFinite(view.zoom) ||
      Math.abs(view.longitude) > 180 ||
      Math.abs(view.latitude) > 90 ||
      view.zoom < 0 ||
      view.zoom > 22
    )
      throw new Error("modernMapView must contain valid longitude, latitude, and zoom numbers.");
    modernMapView = { longitude: view.longitude, latitude: view.latitude, zoom: view.zoom };
  }
  return {
    schemaVersion: "0.1",
    id,
    title: text(metadata.title, `Map ${id} (title not yet recorded)`, "title"),
    placeName: text(metadata.placeName, "Location not yet recorded", "placeName"),
    mapDate: text(metadata.mapDate, "Date not yet recorded", "mapDate"),
    reviewImage: imageName,
    widthPx,
    heightPx,
    targetCrs: "EPSG:3857",
    ...(modernMapView ? { modernMapView } : {}),
    source: {
      title: text(source.title, "Source not yet recorded", "source.title"),
      accessedAt: text(source.accessedAt, "Date not yet recorded", "source.accessedAt"),
      ...(source.repository === undefined
        ? {}
        : { repository: text(source.repository, "", "source.repository") }),
      ...(source.url === undefined ? {} : { url: text(source.url, "", "source.url") }),
      ...(source.locator === undefined
        ? {}
        : { locator: text(source.locator, "", "source.locator") })
    }
  };
}

export async function collectImageMapIntakes(uploads, inbox) {
  const results = [];
  const errors = [];
  for (const dir of await readdir(uploads, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    try {
      if (!idPattern.test(dir.name))
        throw new Error("Folder name must contain 2–81 lowercase letters, numbers, or hyphens.");
      const folder = join(uploads, dir.name);
      const entries = await readdir(folder, { withFileTypes: true });
      if (entries.every((entry) => entry.name === ".gitkeep")) continue;
      if (
        entries.some(
          (entry) =>
            !entry.isFile() ||
            !(
              entry.name === ".gitkeep" ||
              entry.name === "intake.json" ||
              imagePattern.test(entry.name)
            )
        )
      )
        throw new Error(
          "Only .gitkeep, intake.json, and one review-copy image are allowed; remove other files and subfolders."
        );
      try {
        await stat(join(inbox, dir.name));
        throw new Error(`${dir.name}: an inbox folder already exists; use a different map ID.`);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      if (entries.some((entry) => entry.name === "map.json"))
        throw new Error(
          "Do not upload map.json here; add existing manifests to maps/inbox instead."
        );
      const images = entries.filter((entry) => entry.isFile() && imagePattern.test(entry.name));
      if (!images.length) {
        if (entries.some((entry) => entry.name !== ".gitkeep"))
          throw new Error(
            "No recognized review image found; name it review-copy.png, review-copy.jpg, review-copy.jpeg, or review-copy.webp."
          );
        continue;
      }
      if (images.length !== 1)
        throw new Error(`${dir.name}: provide exactly one review-copy image.`);
      const image = images[0].name;
      const imagePath = join(folder, image);
      if ((await stat(imagePath)).size > maxImageBytes)
        throw new Error(`${dir.name}: review image exceeds 8 MiB.`);
      const sidecar = entries.find((entry) => entry.name === "intake.json" && entry.isFile());
      const metaPath = join(folder, "intake.json");
      if (sidecar && (await stat(metaPath)).size > 32 * 1024)
        throw new Error(`${dir.name}: intake.json exceeds 32 KiB.`);
      const metadata = sidecar ? JSON.parse(await readFile(metaPath, "utf8")) : {};
      const manifest = createImageMapManifest({
        id: dir.name,
        imageName: image,
        imageBytes: await readFile(imagePath),
        metadata
      });
      results.push({ id: dir.name, manifest, hasSidecar: Boolean(sidecar) });
    } catch (error) {
      errors.push({ id: dir.name, message: error.message });
    }
  }
  return { intakes: results, errors };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const outputPath = process.argv[2];
  if (!outputPath || basename(outputPath) === "map.json")
    throw new Error("Provide a temporary output file path.");
  await writeFile(
    outputPath,
    JSON.stringify(await collectImageMapIntakes("maps/uploads", "maps/inbox"))
  );
}
