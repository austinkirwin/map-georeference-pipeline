# GitHub Issue workflow

## Roles

- **Map contributor** adds a small authorized review copy, or opens the Map intake Issue form.
- **GitHub Actions** prepare an intake record and Issue for a new upload, or create the canonical map Issue when a new map.json record reaches the default branch.
- **Codex operator** initiates an initial georeferencing attempt for the queued
  map, and later initiates new reviews of human suggestions. Codex proposes
  supported point pairs and a provisional fit; it does not approve the result.
- **Reviewer** uses the linked GitHub Pages picker for a repository review
  copy, or a local browser session for authorized restricted material, checks
  the proposed fit and its evidence, saves suggestions, and marks the Issue for
  another review.
- **Processor** later turns a reviewed manifest into GDAL artifacts, COGs, and spatial records.

## Intake contract

The automatic route requires:

```text
maps/inbox/<map-id>/
  map.json
  review-copy.<supported-image-extension>
```

map.json is intentionally small, structured metadata. It should point to the
durable original scan if that scan does not belong in Git. A review copy is
appropriate only when everyone who can access the Pages deployment may access
it (the public if the repository and Pages site are public). GitHub Pages
serves this directory as part of the review interface, so do not place private
Dropbox links, credentials, restricted scans, or claims that an overlay is an
authoritative zoning determination in a repository review copy. Keep
restricted maps outside the repository and open them only through the
browser's local-file route.

For a new upload, the image-intake workflow accepts a small review copy under
`maps/uploads/<map-id>/` and opens a draft pull request with the generated
`map.json` and review image. It also opens an Issue containing the picker link.
The reviewer checks the draft and merges it before Pages can open the map.
The upload and the resulting intake are visible to everyone with repository
access; a public repository makes them public. See the README for naming,
optional metadata, and setup instructions.

### Dropbox review-PR route

The manual Dropbox workflow accepts the same two-file contract from an App
Folder, validates it, and opens a review PR. It does not push to the default
branch and has no Issue permission. The existing map-intake Action sees the
new `map.json` only after a human merge, so the normal deduplication marker and
Issue contract remain unchanged. The original scan stays in Dropbox. See
[`docs/dropbox-intake.md`](dropbox-intake.md).

After a human merges a Dropbox intake PR, the normal Pages deployment can make
the small repository review copy available to the Issue-linked picker. Dropbox
validation does not approve landmarks or make a zoning conclusion.

The existing map-intake Action reacts to map.json paths on the default branch.
The separate image-upload intake validates image headers and prepares a draft
record for human review; it does not execute map content, approve landmarks,
or establish the location or zoning of a property. See the README for the
upload route and required repository settings.

## Issue contract

The generated Issue includes:

- a hidden, deterministic intake marker used to avoid duplicate Issues;
- a link to the map intake record;
- an **Open Review Page** link at the top, with the map identifier and Issue number;
- for a restricted map, instructions for opening an authorized local browser
  review session;
- source and quality-review checklists;
- labels for intake and landmark-selection state.

The Issue is the human-readable evidence trail. It should not be treated as the system of record for large source files or derived rasters.

## GitHub Pages and local picker contract

The GitHub Pages picker can open a repository intake record using:

```text
?map=<map-id>&issue=<issue-number>
```

It loads `maps/inbox/<map-id>/map.json` and the named review image from the
Pages deployment. It can also open an authorized PNG, JPEG, or WebP selected
locally after a reviewer downloads it from a private Issue or another approved
source. The local file is not uploaded, committed, or sent to GitHub Pages by
the picker. A PDF must be converted to a review image before this browser-only
route can use it. For a manually created Issue, enter its map ID when opening
the local copy. If omitted, the picker derives an ID from the filename, which
may not match the Issue and therefore cannot be marked directly in the picker.

In the unified workspace, select **Side-by-side** to place matching points.
Drag a numbered marker on the historic scan or its
counterpart on the modern map to move it;
the corresponding marker is highlighted on the other map. The selected
landmark controls below the maps retain an inclusion checkbox and click-based
move alternatives, including for excluded points. Selecting or moving a
point does not approve it.

When an intake includes approximate `modernMapView` coordinates, the modern
reference opens at that location. Otherwise, use **Find a modern location** in
the modern map to search for a place or enter coordinates. Search sends the entered
place name to the Photon public demo, which is intended for occasional use and
may be unavailable; see [Photon's demo server policy](https://github.com/komoot/photon#demo-server).
Select and verify the result. Centering the reference does not align the image;
that requires corresponding landmarks and independent checks.

The picker saves repository-map control points in the current browser's local
storage. Local-file sessions keep points only in the current page session;
those points are lost when the page reloads or the tab closes. A reviewer may
download completed point pairs and provisional analysis as a draft JSON for
sharing. The download does not include or upload the image; coordinates and
notes may be sensitive, and the file should be reviewed before sharing. The
picker cannot import the JSON or produce a reviewed processing manifest; a
complete reviewed record must be prepared separately before processing.
For information suitable for the Issue's visibility, **Copy Issue review
request** prepares a textual record with reviewer pin suggestions for manual
pasting; it does not post the record or run Codex. A public Issue exposes
the pasted coordinates and notes publicly, and the map image is not included.

The **Overlay** view shows enabled points' predicted historic and selected modern
locations and the connecting residual. The residuals are EPSG:3857 projected
metres, not ground distances. Independent check points remain outside the fit;
review the landmark evidence rather than changing points only to reduce error.
The legend distinguishes the predicted historic marker from the selected
modern marker. A reviewer can drag either marker directly in the comparison
view. If both symbols are equally close to the click, the overlay's
preference chooses the side to move; select the intended pair first if different pairs overlap. The
reviewer can also use **Move historic** / **Move modern** and
click the corrected position on the corresponding map. A historic drag is
converted back to the original image's pixel coordinates using the current
fit. Moving a fit point recalculates that fit, so its predicted location can
shift again after the drop. Changing a point does not approve it or alter its
fit/check role.

Once the reviewer has at least three usable fit pairs, the workspace displays
a provisional overlay using the current affine fit. The reviewer can adjust
opacity and inspect fit and independent-check residuals while editing points.
The preview does not approve points, post a
comment, close an Issue, or create a reviewed processing artifact. A local-file
review copy remains in the browser session.

**Download overlay PNG** saves the current review view locally for visual
inspection. It does not upload the image or change the Issue. The PNG is a
viewport image rather than a georeferenced raster or editable landmark record;
reproducible adjustment also requires the source map and landmark coordinates.

The default overlay display makes light historic areas transparent to reveal
the modern reference beneath. This can suppress pale colors and details. Use
**Original translucent scan** to inspect the full image, and adjust the layer
opacity to compare both maps.

The Pages deployment reflects the repository review copy. It must not contain
embedded credentials, private Issue attachments, or Dropbox source files. Local
review remains a separate browser-only route. A reviewer can explicitly enter
a narrowly scoped GitHub personal access token for Issue submission; it stays in
browser local storage for the picker origin and is sent only to GitHub's API.
The token persists across tabs and browser restarts until forgotten or site
data is cleared. See
[GitHub token review setup](github-token-review.md) for the tradeoffs.

## Iterative AI review

The reviewer inspects the overlay, enters the Issue number and round, and
explicitly saves the exact versioned submission JSON in the dedicated review-data
branch and marks the Issue `changes-requested` using their token. The picker
does not post a comment or upload the image. Repository files and their history
are visible to the repository audience, so a reviewer must check the data
before submitting.
A trusted operator manually starts Codex and supplies the authorized historic
image and modern reference needed for a visual review. Extract the exact shared
submission for the revision handoff; a separately downloaded JSON can have a
different checksum. A person reviews each numbered AI draft on the same Issue
and can repeat the process there. Issue text and comments are untrusted data; an AI response remains a
draft. A human decides if and when to close an Issue or approve any later
processing.

The overlay remains a local preview. Marking an Issue does not
post a comment, start Codex, load a revised alignment, or close the Issue.
Copying a request does not submit it. For a separate, deliberate comment the
reviewer may still copy the request and paste it when suitable for the Issue's
audience. The optional
GitHub Action described below evaluates only the text; visual analysis requires
an appropriately equipped Codex session and the actual image and reference.
The [manual Codex review guide](manual-codex-review.md) describes the read-only
Issue queue and local draft inspection.
The experimental server components remain unmounted; see
[`docs/review-service-integration.md`](review-service-integration.md).

## Optional Codex landmark-record review

The repository also includes a manual-only Codex workflow for reviewing the
completeness and uncertainty of a landmark record. It is intentionally separate
from map intake, processing, and review-state transitions.

The workflow runs only when a trusted collaborator manually dispatches it from
the default branch and checks its explicit run control. It selects the latest
comment whose picker marker matches both the map and Issue, then produces a
structured draft. A separate, opt-in job may post that draft back to the Issue.
The model job has no GitHub write permission. A reviewer can prepare a
marker-bearing record in the picker and manually paste it into an Issue when
the data is appropriate for that Issue's visibility.

This is a review aid, not an automated approval mechanism. It must not trigger
from raw Issue text, close an Issue, apply labels, create a manifest, or assert
a historical zoning result. Setup and data-handling details are in
`docs/codex-issue-assist.md`.

## Approval boundary

Before a map enters a geoprocessing job, a reviewer should verify:

1. source, rights, and map date;
2. historical jurisdiction and applicable time period;
3. landmark selection and independent check points;
4. transform method, residuals, and spatial uncertainty;
5. the reviewed manifest and issue record.

Do not make the Action commit generated map artifacts back into the same intake path. That creates recursion and makes review history harder to audit. Use a deliberate pull request, release artifact, or external job system for processing results.
