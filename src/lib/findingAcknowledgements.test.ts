import { describe, expect, it } from "vitest";
import {
  findingAcknowledgementKey,
  hydrateFindingProgress,
  readFindingAcknowledgements,
  writeFindingAcknowledgements
} from "./findingAcknowledgements";

function memoryStorage(): Storage {
  const entries = new Map<string, string>();
  return {
    get length() {
      return entries.size;
    },
    clear: () => entries.clear(),
    getItem: (key) => entries.get(key) ?? null,
    key: (index) => [...entries.keys()][index] ?? null,
    removeItem: (key) => entries.delete(key),
    setItem: (key, value) => void entries.set(key, value)
  };
}

describe("AI finding acknowledgements", () => {
  it("keeps session-only checkmarks through a review reload without leaking to another scope", () => {
    const progress = { scope: "map-a:revision-1", completed: ["one"], persistent: false };
    const duringReload = hydrateFindingProgress(progress, "", "", undefined);
    expect(duringReload).toBe(progress);
    expect(duringReload.scope).not.toBe("");
    expect(hydrateFindingProgress(duringReload, progress.scope, "key", undefined)).toBe(progress);
    expect(hydrateFindingProgress(progress, "map-a:revision-2", "other", undefined)).toEqual({
      scope: "map-a:revision-2",
      completed: [],
      persistent: false
    });
  });

  it("persists checked IDs per scope and removes unchecked IDs", () => {
    const storage = memoryStorage();
    const first = findingAcknowledgementKey("owner/repo", "map-a", 7, "revision-1");
    const others = [
      findingAcknowledgementKey("owner/other", "map-a", 7, "revision-1"),
      findingAcknowledgementKey("owner/repo", "map-b", 7, "revision-1"),
      findingAcknowledgementKey("owner/repo", "map-a", 8, "revision-1"),
      findingAcknowledgementKey("owner/repo", "map-a", 7, "revision-2")
    ];
    expect(writeFindingAcknowledgements(storage, first, ["one", "two"])).toBe(true);
    expect(readFindingAcknowledgements(storage, first)).toEqual(["one", "two"]);
    for (const other of others) expect(readFindingAcknowledgements(storage, other)).toEqual([]);
    expect(writeFindingAcknowledgements(storage, first, ["two"])).toBe(true);
    expect(readFindingAcknowledgements(storage, first)).toEqual(["two"]);
    expect(writeFindingAcknowledgements(storage, first, [])).toBe(true);
    expect(readFindingAcknowledgements(storage, first)).toEqual([]);
  });

  it("ignores corrupted or oversized stored data and rejects invalid writes", () => {
    const storage = memoryStorage();
    for (const raw of ["{", "{}", '["valid",42]', '["bad id"]', "x".repeat(9001)]) {
      storage.setItem("key", raw);
      expect(readFindingAcknowledgements(storage, "key")).toEqual([]);
    }
    expect(writeFindingAcknowledgements(storage, "key", ["bad id"])).toBe(false);
    expect(writeFindingAcknowledgements(storage, "key", Array(101).fill("valid"))).toBe(false);
  });

  it("returns no saved acknowledgements and reports failed writes when storage is unavailable", () => {
    const inaccessible = {
      ...memoryStorage(),
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      }
    } as Storage;
    for (const storage of [undefined, inaccessible]) {
      expect(readFindingAcknowledgements(storage, "key")).toEqual([]);
      expect(writeFindingAcknowledgements(storage, "key", ["one"])).toBe(false);
    }
  });
});
