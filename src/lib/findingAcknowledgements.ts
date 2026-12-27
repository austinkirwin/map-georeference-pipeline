const MAX_FINDINGS = 100;
const MAX_STORED_CHARS = 9000;
const FINDING_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;

export interface FindingProgress {
  scope: string;
  completed: string[];
  persistent: boolean;
}

/** Preserve session-only progress during a temporary review reload. */
export function hydrateFindingProgress(
  previous: FindingProgress,
  scope: string,
  storageKey: string,
  storage: Storage | undefined
): FindingProgress {
  if (!storageKey || previous.scope === scope) return previous;
  return {
    scope,
    completed: readFindingAcknowledgements(storage, storageKey),
    persistent: Boolean(storage)
  };
}

/** Keep progress distinct for each map, Issue, and exact AI revision. */
export function findingAcknowledgementKey(
  repository: string,
  mapId: string,
  issueNumber: number | undefined,
  revisionSha256: string
): string {
  return `georef-finding-acknowledgements:${JSON.stringify([repository.toLowerCase(), mapId, issueNumber ?? null, revisionSha256])}`;
}

/** Read only bounded finding IDs; unavailable or corrupt storage starts empty. */
export function readFindingAcknowledgements(storage: Storage | undefined, key: string): string[] {
  try {
    const raw = storage?.getItem(key);
    if (!raw || raw.length > MAX_STORED_CHARS) return [];
    const parsed: unknown = JSON.parse(raw);
    if (
      !Array.isArray(parsed) ||
      parsed.length > MAX_FINDINGS ||
      parsed.some((id) => typeof id !== "string" || !FINDING_ID.test(id))
    )
      return [];
    return [...new Set(parsed)];
  } catch {
    return [];
  }
}

/** True only when the browser accepted the write; false means session-only state. */
export function writeFindingAcknowledgements(
  storage: Storage | undefined,
  key: string,
  completed: string[]
): boolean {
  if (
    !storage ||
    !Array.isArray(completed) ||
    completed.length > MAX_FINDINGS ||
    completed.some((id) => typeof id !== "string" || !FINDING_ID.test(id))
  )
    return false;
  try {
    storage.setItem(key, JSON.stringify([...new Set(completed)]));
    return true;
  } catch {
    return false;
  }
}
