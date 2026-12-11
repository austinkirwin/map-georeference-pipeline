import { afterEach, describe, expect, it, vi } from "vitest";
import { readRevisionImage } from "./revisionImage";

const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0]);
const base = "https://picker.example/repository/?map=test-map";
const expected = { width: 100, height: 80 };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function stubDigest() {
  vi.stubGlobal("window", {
    crypto: { subtle: { digest: vi.fn(async () => new Uint8Array(32).fill(1).buffer) } }
  });
}

describe("revision image verification", () => {
  it("hashes the exact bytes and verifies a same-origin image's decoded dimensions", async () => {
    stubDigest();
    const read = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(png));
    const dimensions = vi.fn(async (image: Blob) => {
      expect(image.type).toBe("image/png");
      return expected;
    });
    const result = await readRevisionImage("/repository/map.png", base, expected, read, dimensions);
    expect(result.sha256).toBe("01".repeat(32));
    expect(new Uint8Array(await result.image.arrayBuffer())).toEqual(png);
    expect(read.mock.calls[0][0]).toBe("https://picker.example/repository/map.png");
    expect(read.mock.calls[0][1]).toMatchObject({ credentials: "same-origin", redirect: "error" });
  });

  it("rejects foreign, unsupported, oversized, and wrong-dimension images", async () => {
    stubDigest();
    const read = vi.fn(async () => new Response(png));
    const dimensions = vi.fn(async () => expected);
    await expect(
      readRevisionImage("https://other.example/map.png", base, expected, read, dimensions)
    ).rejects.toThrow("local or from this site");
    expect(read).not.toHaveBeenCalled();
    await expect(
      readRevisionImage(
        "/map.png",
        base,
        expected,
        vi.fn(async () => new Response("not an image")),
        dimensions
      )
    ).rejects.toThrow("PNG, JPEG, or WebP");
    await expect(
      readRevisionImage(
        "/map.png",
        base,
        expected,
        vi.fn(
          async () => new Response(png, { headers: { "content-length": String(51 * 1024 * 1024) } })
        ),
        dimensions
      )
    ).rejects.toThrow("50 MiB");
    await expect(
      readRevisionImage(
        "/map.png",
        base,
        expected,
        read,
        vi.fn(async () => ({ width: 101, height: 80 }))
      )
    ).rejects.toThrow("dimensions");
  });

  it("allows browser-local blob images for the same origin", async () => {
    stubDigest();
    const read = vi.fn(async () => new Response(png));
    const result = await readRevisionImage(
      "blob:https://picker.example/abc",
      base,
      expected,
      read,
      async () => expected
    );
    expect(result.image.type).toBe("image/png");
  });

  it("revokes the temporary image URL when decoding fails", async () => {
    vi.stubGlobal("window", {
      crypto: { subtle: { digest: vi.fn(async () => new Uint8Array(32).buffer) } },
      setTimeout,
      clearTimeout
    });
    vi.stubGlobal(
      "Image",
      class {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(_value: string) {
          queueMicrotask(() => this.onerror?.());
        }
      }
    );
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:https://picker.example/temporary");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    await expect(
      readRevisionImage("/map.png", base, expected, async () => new Response(png))
    ).rejects.toThrow("could not be decoded");
    expect(revoke).toHaveBeenCalledWith("blob:https://picker.example/temporary");
  });
});
