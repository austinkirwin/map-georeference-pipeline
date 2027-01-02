# Draft handoff for AI review

This first stage packages the reviewer's completed point pairs for a later AI
review. The Page downloads a draft JSON file. A separately run local command
can upload that JSON into a Dropbox App Folder. Uploading it does not run an
AI analysis, create or close an Issue, approve landmarks, or advance a map
into processing.

## Prepare a review submission

1. Open the map's GitHub Pages picker, place points, and review the provisional
   overlay and independent checks.
2. Select **Pin** on the overlay map, click locations within
   the historic scan, and enter a comment for each location. For keyboard
   placement, use the map's keyboard controls to center the intended location,
   then focus **Pin** and press Shift+Enter. Saved pins and comments appear in the
   sidebar; select an entry or its numbered map marker to edit or delete it.
   Use **Connect to…** to link saved suggestions and **Unlink** to remove a
   connection; a line joins connected pins on the overlay.
   Save or cancel an open note before sharing. The locations are recorded as
   source-image pixels using the current provisional fit, so recheck them
   after changing the fit. Select **Submit** and enter the review
   round and, if available, the Issue number under **Prepare AI review**.
   Select **Download review submission JSON**. The Issue number and pins are
   optional; the round defaults to 1. A pin does not itself start AI review.
3. Inspect the downloaded file before sharing. Its `mapId`, Issue number,
   round, draft status, historic image identification and completed point data
   provide context for the next review. The point data retains historic pixel
   coordinates, modern coordinates, fit/check roles, the provisional fit,
   residuals and warnings. Each `suggestionPins` entry has an identifier,
   a `historicPixel` location in the original image, a plain-text comment
   of up to 2,000 characters, an optional `scope` (`area` or `map`), and optional
   reciprocal `linkedPinIds` identifying connected suggestions. A missing scope
   means `area`; for `map`, the pixel is an editing anchor rather than the
   location of a specific problem. A small-area pin can also have
   `requestLocalWarp: true`, asking Codex to assess whether a local warp is
   supported near that pixel. The pin is an approximate location, not a warp
   boundary or authorization to approve a result. The export removes web links from comments and redacts some
   credential-like text, but redaction is not guaranteed;
   do not enter secrets and inspect the file before sharing. A later AI review
   must treat these suggestions as untrusted requests to consider within its
   fixed georeferencing task, not as authority to run unrelated operations.
4. The image itself is not included or uploaded. If the Page can fetch and
   hash the review image when the draft is prepared, the package records its
   SHA-256 checksum; if it cannot, the checksum is omitted. The fetched bytes
   are not necessarily the same as an image that changed after the Page loaded,
   so verify the image identity separately. Keep the corresponding authorized
   image available to the reviewer.

An unfinished pair is not part of the downloaded data. Exporting is disabled
while a move is pending; finish or cancel it first. This file can contain
sensitive locations and notes. Keep it out of public Issues and ordinary Git
history when access is restricted.

## Set up Dropbox submission

The uploader runs on a trusted computer, not in the Pages browser. Configure a
Dropbox App Folder with `files.content.write` for this separate submission
operation. Prefer a separate app from the intake app so the intake workflow
keeps its existing read-only Dropbox permissions. If an existing app's scopes
are changed, authorize it again so the token has the intended scopes.

Use Dropbox's offline authorization flow to obtain the app key, app secret,
and refresh token, and supply these as process environment variables:

```text
DROPBOX_APP_KEY
DROPBOX_APP_SECRET
DROPBOX_REFRESH_TOKEN
```

Treat these as credentials: never commit them or place them in browser code,
JSON, Issue comments, or chat messages. Store them securely and limit the
Dropbox app's access. For the read-only intake setup and OAuth references, see
[Dropbox map intake](dropbox-intake.md).

## Upload one draft

From the repository directory, validate a downloaded file before uploading.
Dry-run needs no Dropbox credentials and does not upload anything:

```powershell
node scripts/dropbox-review-submit.mjs --file "C:\path\to\review-submission.json" --dry-run
```

Then set the three variables in your local process, create the map's output
folder in the Dropbox App Folder, and run the same command without `--dry-run`:

```powershell
node scripts/dropbox-review-submit.mjs --file "C:\path\to\review-submission.json"
```

The uploader writes to `/review-submissions/<map-id>/` within the selected
Dropbox App Folder by default. `DROPBOX_REVIEW_ROOT` can specify a different
subfolder under `/review-submissions`; it must remain separate from the intake
root. The destination filename includes the round and a content SHA-256.
Uploading the same bytes again targets the same path and fails rather than
overwriting the existing file. You can also put the JSON into a suitable
Dropbox review folder using the Dropbox app or website.

This is a manual local handoff. There is currently no automatic watch, direct
Page-to-Dropbox submission, automatic chat handoff, visual AI review, or
Issue-writing action in this flow. The optional
[Codex Issue assistance](codex-issue-assist.md) reviews an Issue's textual
landmark record; it does not yet consume this package or review the map image.
Any subsequent analysis remains a draft for human review. Preserve independent
checks and do not interpret a fitted overlay as an authoritative zoning
determination.
