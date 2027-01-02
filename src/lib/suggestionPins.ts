/** A reviewer note anchored to native historic-image pixels (top-left origin). */
export interface SuggestionPin {
  id: string;
  historicPixel: { x: number; y: number };
  comment: string;
  /** Missing on older pins, which are interpreted as small-area suggestions. */
  scope?: "area" | "map";
  /** Ask the reviewer to investigate a possible local warp near this pin. */
  requestLocalWarp?: boolean;
  /** Linked pin IDs are reciprocal and identify relationships within this map review. */
  linkedPinIds?: string[];
}

export const MAX_SUGGESTION_PINS = 100;
export const MAX_SUGGESTION_COMMENT_LENGTH = 2000;

/** Validate untrusted stored or exported pins, returning independent, trimmed copies. */
export function validateSuggestionPins(
  value: unknown,
  width: number,
  height: number
): SuggestionPin[] {
  if (
    !Array.isArray(value) ||
    value.length > MAX_SUGGESTION_PINS ||
    !Number.isFinite(width) ||
    width <= 0 ||
    !Number.isFinite(height) ||
    height <= 0
  ) {
    throw new Error("Invalid suggestion pins or map dimensions.");
  }
  const ids = new Set<string>();
  const pins = value.map((pin: unknown): SuggestionPin => {
    if (!pin || typeof pin !== "object" || Array.isArray(pin)) {
      throw new Error("Invalid suggestion pin.");
    }
    const entry = pin as Record<string, unknown>;
    const pixel = entry.historicPixel;
    if (!pixel || typeof pixel !== "object" || Array.isArray(pixel)) {
      throw new Error("Invalid suggestion pin location.");
    }
    const { x, y } = pixel as Record<string, unknown>;
    if (
      typeof entry.id !== "string" ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(entry.id) ||
      ids.has(entry.id) ||
      typeof x !== "number" ||
      !Number.isFinite(x) ||
      x < 0 ||
      x > width ||
      typeof y !== "number" ||
      !Number.isFinite(y) ||
      y < 0 ||
      y > height ||
      typeof entry.comment !== "string" ||
      entry.comment.length > MAX_SUGGESTION_COMMENT_LENGTH ||
      !entry.comment.trim() ||
      (entry.scope !== undefined && entry.scope !== "area" && entry.scope !== "map") ||
      (entry.requestLocalWarp !== undefined && typeof entry.requestLocalWarp !== "boolean") ||
      (entry.requestLocalWarp === true && entry.scope === "map") ||
      (entry.linkedPinIds !== undefined &&
        (!Array.isArray(entry.linkedPinIds) ||
          entry.linkedPinIds.length >= MAX_SUGGESTION_PINS ||
          entry.linkedPinIds.some(
            (id: unknown) => typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id)
          ) ||
          new Set(entry.linkedPinIds).size !== entry.linkedPinIds.length))
    ) {
      throw new Error("Invalid suggestion pin.");
    }
    ids.add(entry.id);
    const linkedPinIds = entry.linkedPinIds as string[] | undefined;
    return {
      id: entry.id,
      historicPixel: { x, y },
      comment: entry.comment.trim(),
      ...(entry.scope === "area" || entry.scope === "map" ? { scope: entry.scope } : {}),
      ...(typeof entry.requestLocalWarp === "boolean"
        ? { requestLocalWarp: entry.requestLocalWarp }
        : {}),
      ...(linkedPinIds?.length ? { linkedPinIds: [...linkedPinIds].sort() } : {})
    };
  });
  const byId = new Map(pins.map((pin) => [pin.id, pin]));
  for (const pin of pins) {
    for (const linkedId of pin.linkedPinIds ?? []) {
      if (linkedId === pin.id || !byId.get(linkedId)?.linkedPinIds?.includes(pin.id)) {
        throw new Error("Invalid suggestion pin connection.");
      }
    }
  }
  return pins;
}

/** Link or unlink two existing pins as a single reciprocal operation. */
export function setSuggestionPinLink(
  pins: SuggestionPin[],
  firstId: string,
  secondId: string,
  linked: boolean
): SuggestionPin[] {
  if (
    firstId === secondId ||
    !pins.some((pin) => pin.id === firstId) ||
    !pins.some((pin) => pin.id === secondId)
  ) {
    throw new Error("Select two different existing suggestion pins.");
  }
  return pins.map((pin) => {
    const other = pin.id === firstId ? secondId : pin.id === secondId ? firstId : undefined;
    if (!other) return pin;
    const links = new Set(pin.linkedPinIds ?? []);
    if (linked) links.add(other);
    else links.delete(other);
    const result = { ...pin };
    if (links.size) result.linkedPinIds = [...links].sort();
    else delete result.linkedPinIds;
    return result;
  });
}

/** Remove a pin and all references to it. */
export function removeSuggestionPin(pins: SuggestionPin[], pinId: string): SuggestionPin[] {
  return pins
    .filter((pin) => pin.id !== pinId)
    .map((pin) => {
      if (!pin.linkedPinIds?.includes(pinId)) return pin;
      const links = pin.linkedPinIds.filter((id) => id !== pinId);
      const result = { ...pin };
      if (links.length) result.linkedPinIds = links;
      else delete result.linkedPinIds;
      return result;
    });
}
