/** Shared Issue labels. A state label is workflow metadata, not an approval. */
export const REVIEW_STATE_LABELS = Object.freeze([
  {
    name: "queued",
    color: "D4C5F9",
    description: "Waiting for an initial Codex georeference draft."
  },
  { name: "tracing", color: "1D76DB", description: "An operator is working on a draft alignment." },
  { name: "needs-review", color: "FBCA04", description: "A draft is ready for human inspection." },
  {
    name: "changes-requested",
    color: "D93F0B",
    description: "A reviewer requested a draft review or changes."
  },
  {
    name: "approved",
    color: "0E8A16",
    description: "Reserved for an explicit human review decision."
  },
  { name: "failed", color: "B60205", description: "A review attempt needs manual attention." }
]);

export const INTAKE_LABELS = Object.freeze([
  { name: "map:intake", color: "0E8A16", description: "A map awaiting georeferencing intake." },
  {
    name: "georeference:needs-landmarks",
    color: "FBCA04",
    description: "Landmark selection is needed."
  }
]);

/** Existing labels outside this exact set are never treated as workflow states. */
export function reviewQueueState(labels) {
  if (!Array.isArray(labels)) return "unknown";
  const names = new Set(REVIEW_STATE_LABELS.map((label) => label.name));
  const states = new Set();
  for (const label of labels) {
    const name = typeof label === "string" ? label : label?.name;
    if (typeof name === "string" && names.has(name.toLowerCase())) states.add(name.toLowerCase());
  }
  if (states.size > 1) return "conflicting";
  return states.size === 1 ? [...states][0] : "unlabeled";
}
