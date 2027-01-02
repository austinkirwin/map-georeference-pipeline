import type { buildReviewSubmission } from "./reviewSubmission";

export type ReviewSubmission = ReturnType<typeof buildReviewSubmission>;

export const SECTION_START = "<!-- georef-review-submission:start -->";
export const SECTION_END = "<!-- georef-review-submission:end -->";
export const JSON_START = "<!-- georef-review-submission-json-base64:start -->";
export const JSON_END = "<!-- georef-review-submission-json-base64:end -->";
const MAX_BODY_BYTES = 60000;
const TOKEN =
  /\b(?:github_pat_[A-Za-z0-9_]{10,}|gh[pousr]_[A-Za-z0-9_]{10,}|sk-[A-Za-z0-9_-]{12,})\b/i;

/** Preserve exact JSON bytes across GitHub's Issue-body transport. */
function encodeBytes(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

function safeText(value: string): string {
  return value
    .replace(/[\r\n]+/g, " ")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("@", "&#64;")
    .replace(/([\\`*_{}[\]()#!|])/g, "\\$1");
}

/** Replace one explicit machine-owned section, preserving the surrounding Issue body. */
export function buildReviewIssueBody(
  body: string,
  submission: ReviewSubmission,
  activeToken: string
): string {
  const json = JSON.stringify(submission, null, 2);
  if (json.includes(activeToken) || TOKEN.test(json))
    throw new Error(
      "The review data appears to contain a credential. Remove it before submitting."
    );
  const starts = [...body.matchAll(/<!--\s*georef-review-submission:start\s*-->/gi)];
  const ends = [...body.matchAll(/<!--\s*georef-review-submission:end\s*-->/gi)];
  const prefixes = [...body.matchAll(/<!--\s*georef-review-submission:/gi)];
  const dataMarkers = [...body.matchAll(/<!--\s*georef-review-submission-json-base64:/gi)];
  if (
    (starts.length !== 0 || ends.length !== 0 || prefixes.length !== 0) &&
    (starts.length !== 1 ||
      ends.length !== 1 ||
      prefixes.length !== 2 ||
      starts[0][0] !== SECTION_START ||
      ends[0][0] !== SECTION_END ||
      starts[0].index === undefined ||
      ends[0].index === undefined ||
      ends[0].index < starts[0].index)
  )
    throw new Error(
      "The existing review section is ambiguous or malformed. Inspect the Issue manually."
    );
  if (starts.length === 0 && dataMarkers.length !== 0)
    throw new Error(
      "The existing review section is ambiguous or malformed. Inspect the Issue manually."
    );
  const points = submission.pointData.controlPoints.map(
    (point) =>
      `- ${safeText(point.label)} (${point.role}, ${point.enabled ? "enabled" : "disabled"}): pixel (${point.historicPixel.x}, ${point.historicPixel.y}); longitude/latitude (${point.modernLocation.longitude}, ${point.modernLocation.latitude})`
  );
  const pinNumbers = new Map(submission.suggestionPins.map((pin, index) => [pin.id, index + 1]));
  const pins = submission.suggestionPins.map((pin, index) => {
    const linked = (pin.linkedPinIds ?? []).map((id) => `Pin ${pinNumbers.get(id)}`).join(", ");
    const scope =
      pin.scope === "map" ? "entire map; anchor " : pin.scope === "area" ? "small area; " : "";
    return `- Pin ${index + 1}, ${scope}pixel (${pin.historicPixel.x}, ${pin.historicPixel.y})${pin.requestLocalWarp ? "; local warp assessment requested" : ""}${linked ? `; linked to ${linked}` : ""}: ${safeText(pin.comment)}`;
  });
  const reference = submission.referenceContext;
  const captured = reference?.points.filter((point) => point.status === "available") ?? [];
  const referenceLines = reference
    ? [
        "**Modern reference candidates**",
        `Partial and unverified: ${captured.length} of ${reference.points.length} points have a loaded-tile snapshot. Geometric crossings may not be road intersections.`,
        ...(reference.source
          ? [
              "Source: © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright); [OpenMapTiles](https://openmaptiles.org/); [OpenFreeMap](https://openfreemap.org/). Map data: [ODbL-1.0](https://opendatacommons.org/licenses/odbl/1-0/)."
            ]
          : []),
        ...captured.map((point) => {
          if (point.status !== "available") return "";
          const roads = point.roads
            .map((road) => (road ? `${safeText(road.name)} (${road.distanceMeters} m)` : ""))
            .filter(Boolean)
            .join(", ");
          const crossings = point.intersections
            .map((item) =>
              item
                ? `${safeText(item.roads[0])} / ${safeText(item.roads[1])} (${item.distanceMeters} m)`
                : ""
            )
            .filter(Boolean)
            .join(", ");
          return `- ${safeText(point.pointId)}: roads: ${roads || "none captured"}; possible crossings: ${crossings || "none captured"}${point.truncated ? "; results truncated" : ""}`;
        }),
        ""
      ]
    : [];
  const section = [
    SECTION_START,
    `**Draft review round ${submission.round}** — human verification required.`,
    "",
    ...(submission.requestAiControlPoints === true
      ? [
          "**AI control point request:** Suggest candidate landmark pairs for human review, keeping fit and independent check points separate.",
          ""
        ]
      : []),
    "**Point pairs**",
    ...points,
    "",
    "**Suggestion pins**",
    ...(pins.length ? pins : ["- No suggestions."]),
    "",
    ...referenceLines,
    "The original map image is not included. Residuals and point locations require human review.",
    "",
    "<details><summary>Machine-readable review data</summary>",
    "",
    JSON_START,
    encodeBytes(new TextEncoder().encode(json)),
    JSON_END,
    "",
    "</details>",
    SECTION_END
  ].join("\n");
  let next: string;
  if (starts.length === 1 && ends[0].index !== undefined && starts[0].index !== undefined) {
    const existing = body.slice(starts[0].index, ends[0].index + SECTION_END.length);
    if (
      dataMarkers.length !== 2 ||
      !new RegExp(`${JSON_START}\\r?\\n[A-Za-z0-9+/]+={0,2}\\r?\\n${JSON_END}`).test(existing)
    )
      throw new Error(
        "The existing review section is ambiguous or malformed. Inspect the Issue manually."
      );
    next =
      body.slice(0, starts[0].index) + section + body.slice(ends[0].index + SECTION_END.length);
  } else {
    next = `${body}${body ? "\n\n" : ""}### Georeference review submission\n\n${section}`;
  }
  if (new TextEncoder().encode(next).length > MAX_BODY_BYTES)
    throw new Error(
      "The Issue description would exceed the 60 KB limit. Share the JSON separately instead."
    );
  return next;
}
