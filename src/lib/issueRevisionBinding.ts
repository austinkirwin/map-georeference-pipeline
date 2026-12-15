/** Bind fetched review files to the Page that requested them. */
export interface LoadedIssueReview {
  mapId: string;
  issueNumber: number;
  imageUrl: string;
  sourceIssueNumber: number;
  reviewIssueNumber?: number;
}

export function issueReviewMatches(
  loaded: LoadedIssueReview | undefined,
  current: { mapId: string; issueNumber?: number; imageUrl: string }
): boolean {
  return (
    !loaded ||
    (loaded.mapId === current.mapId &&
      loaded.issueNumber === current.issueNumber &&
      loaded.imageUrl === current.imageUrl)
  );
}
