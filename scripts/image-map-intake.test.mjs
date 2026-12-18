import { Buffer } from "node:buffer";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { collectImageMapIntakes, createImageMapManifest } from "./image-map-intake.mjs";

function png(width = 400, height = 300) {
  const bytes = Buffer.alloc(24);
  Buffer.from("89504e470d0a1a0a", "hex").copy(bytes);
  bytes.write("IHDR", 12);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

describe("image upload intake", () => {
  it("generates a manifest with measured dimensions and honest unknowns", () => {
    const manifest = createImageMapManifest({
      id: "example-map",
      imageName: "review-copy.png",
      imageBytes: png()
    });
    expect(manifest).toMatchObject({
      widthPx: 400,
      heightPx: 300,
      placeName: "Location not yet recorded",
      mapDate: "Date not yet recorded",
      source: { title: "Source not yet recorded", accessedAt: "Date not yet recorded" }
    });
    expect(manifest.modernMapView).toBeUndefined();
    expect(manifest.storage).toBeUndefined();
  });

  it("preserves supplied metadata and a provisional modern-map view", () => {
    const manifest = createImageMapManifest({
      id: "example-map",
      imageName: "review-copy.png",
      imageBytes: png(),
      metadata: {
        title: "Example",
        placeName: "Example City",
        mapDate: "1930",
        source: { title: "Local archive", accessedAt: "2026-01-01" },
        modernMapView: { longitude: -85, latitude: 42, zoom: 12 }
      }
    });
    expect(manifest).toMatchObject({
      title: "Example",
      placeName: "Example City",
      mapDate: "1930",
      modernMapView: { longitude: -85, latitude: 42, zoom: 12 },
      source: { title: "Local archive", accessedAt: "2026-01-01" }
    });
  });

  it("rejects unsafe IDs, wrong file content, and invalid views", () => {
    expect(() =>
      createImageMapManifest({ id: "../map", imageName: "review-copy.png", imageBytes: png() })
    ).toThrow();
    expect(() =>
      createImageMapManifest({ id: "example-map", imageName: "review-copy.jpg", imageBytes: png() })
    ).toThrow();
    expect(() =>
      createImageMapManifest({
        id: "example-map",
        imageName: "review-copy.png",
        imageBytes: png(),
        metadata: { modernMapView: { longitude: 181, latitude: 42, zoom: 12 } }
      })
    ).toThrow();
    expect(() =>
      createImageMapManifest({
        id: "example-map",
        imageName: "review-copy.png",
        imageBytes: png(10001, 10000)
      })
    ).toThrow(/100 million/);
  });

  it("rejects JPEG EXIF because the displayed orientation may change coordinates", () => {
    const bytes = Buffer.from("ffd8ffe1000a4578696600000000", "hex");
    expect(() =>
      createImageMapManifest({ id: "example-map", imageName: "review-copy.jpg", imageBytes: bytes })
    ).toThrow(/EXIF/);
  });

  it("reads a staged upload without writing a manifest or overwriting an existing intake", async () => {
    const root = await mkdtemp(join(tmpdir(), "map-upload-"));
    try {
      const uploads = join(root, "uploads");
      const inbox = join(root, "inbox");
      const folder = join(uploads, "example-map");
      await mkdir(folder, { recursive: true });
      await mkdir(inbox);
      await writeFile(join(folder, "review-copy.png"), png());
      await writeFile(join(folder, "intake.json"), JSON.stringify({ placeName: "Example City" }));
      const result = await collectImageMapIntakes(uploads, inbox);
      expect(result.intakes).toHaveLength(1);
      expect(result.intakes[0]).toMatchObject({
        id: "example-map",
        hasSidecar: true,
        manifest: { placeName: "Example City" }
      });
      await expect(readFile(join(folder, "map.json"))).rejects.toMatchObject({ code: "ENOENT" });
      await mkdir(join(inbox, "example-map"));
      const conflict = await collectImageMapIntakes(uploads, inbox);
      expect(conflict.intakes).toHaveLength(0);
      expect(conflict.errors[0].message).toMatch(/already exists/);
      await rm(join(folder, "review-copy.png"));
      await rm(join(folder, "intake.json"));
      await writeFile(join(folder, ".gitkeep"), "");
      expect(await collectImageMapIntakes(uploads, inbox)).toEqual({ intakes: [], errors: [] });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("continues valid uploads when a different folder is invalid", async () => {
    const root = await mkdtemp(join(tmpdir(), "map-upload-batch-"));
    try {
      const uploads = join(root, "uploads");
      const inbox = join(root, "inbox");
      await mkdir(join(uploads, "good-map"), { recursive: true });
      await mkdir(join(uploads, "bad-map"), { recursive: true });
      await mkdir(inbox);
      await writeFile(join(uploads, "good-map", "review-copy.png"), png());
      await writeFile(join(uploads, "bad-map", "review-copy.png"), Buffer.from("invalid"));
      const result = await collectImageMapIntakes(uploads, inbox);
      expect(result.intakes.map((item) => item.id)).toEqual(["good-map"]);
      expect(result.errors.map((item) => item.id)).toEqual(["bad-map"]);
      await writeFile(join(uploads, "good-map", "unexpected.pdf"), "not a review copy");
      const withExtraFile = await collectImageMapIntakes(uploads, inbox);
      expect(withExtraFile.intakes).toHaveLength(0);
      expect(withExtraFile.errors.find((item) => item.id === "good-map").message).toMatch(
        /Only .gitkeep/
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
