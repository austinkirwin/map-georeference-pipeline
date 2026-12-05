/** A reviewer note anchored to native historic-image pixels (top-left origin). */
export interface SuggestionPin {
  id: string;
  historicPixel: { x: number; y: number };
  comment: string;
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
  return value.map((pin: unknown) => {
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
      !entry.comment.trim()
    ) {
      throw new Error("Invalid suggestion pin.");
    }
    ids.add(entry.id);
    return { id: entry.id, historicPixel: { x, y }, comment: entry.comment.trim() };
  });
}
