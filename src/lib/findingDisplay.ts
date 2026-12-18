/** Prepare a finding for display without changing the stored review text. */
export function formattedFindingText(text: string): string {
  const sentences = text.trim().split(/(?<=[.!?])\s+/u);
  const shown: string[] = [];

  for (const sentence of sentences) {
    if (!/\b(?:residuals?|rmse)\b/i.test(sentence)) {
      if (sentence) shown.push(sentence);
      continue;
    }

    // Preserve actionable clauses while omitting separate residual/RMSE details.
    const pieces = sentence
      .split(/;\s*/u)
      .flatMap((part) =>
        part.split(
          /,\s+(?=(?:(?:please|then)\s+)?(?:verify|check|inspect|confirm|review|compare|identify|investigate|recheck)\b|(?:(?:which|where|whose|with|and|but)\s+)?(?:the\s+)?(?:fit\s+|check\s+)?(?:residuals?|rmse)\b)|\s+(?:and|but)\s+(?=(?:(?:please|then)\s+)?(?:verify|check|inspect|confirm|review|compare|identify|investigate|recheck)\b)|\s+because\s+(?=(?:the\s+)?(?:fit\s+|check\s+)?(?:residuals?|rmse)\b)/iu
        )
      );
    const kept = pieces
      .map((piece) => piece.trim())
      .map((piece) => {
        if (
          /\bresidual\b.*\b(?:does not|cannot|doesn't|can't)\b.*\bwhich\b.*\b(?:wrong|incorrect)\b/i.test(
            piece
          )
        )
          return "It is uncertain which point needs correction";
        return piece;
      })
      .filter(
        (piece) =>
          piece &&
          (!/\b(?:residuals?|rmse)\b/i.test(piece) ||
            /^(?:(?:fit|check)(?:\s+point)?\s+\d+\s*:\s*)?(?:please\s+)?(?:verify|check(?!\s+(?:rmse|residual|\d+\s*:))|inspect|confirm|review|compare|identify|investigate|recheck)\b/i.test(
              piece
            ))
      );
    if (kept.length) {
      let result = kept
        .join("; ")
        .replace(
          /; It is uncertain which point needs correction/g,
          ". It is uncertain which point needs correction"
        );
      if (/[.!?]$/u.test(sentence) && !/[.!?]$/u.test(result)) result += sentence.slice(-1);
      shown.push(result);
    }
  }

  const result = shown.join(" ");
  if (!result) return "Review this finding against the map and sources.";
  if (/^Reviewed draft position;\s*current point may differ\.$/i.test(result))
    return result + " Review this finding against the map and sources.";
  return result;
}
