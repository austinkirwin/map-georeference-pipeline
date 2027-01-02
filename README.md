# Historical Map Georeferencing Pipeline

This project uses GitHub as the intake and human-review record for historical
map georeferencing. The browser interface is a GitHub Pages static site; map
Issues hold the review queue and a trusted operator starts Codex manually.

Map intake Issues record source information, landmark-review discussion, and
quality checks; later AI drafts are recorded on the same Issue.
When a `map.json` intake record reaches the default branch under
`maps/inbox/<map-id>/`, the map-intake Action creates an intake Issue with a
direct GitHub Pages picker link for that map and Issue number.
To mark an Issue for review, a reviewer may enter a personal GitHub token, which
the picker keeps in this browser profile's local storage for the picker origin
and sends to GitHub's API only. It persists across tabs and browser restarts
until forgotten or site data is cleared, and scripts running on that origin
can access it. No Dropbox or OpenAI credential
belongs in the browser. The picker saves the submission in the dedicated
`georeference-review-data` branch and changes the Issue label only after the
reviewer explicitly selects the review button. The review data and its Git
history are visible to everyone with repository access; a public repository
makes them public even if subsequently deleted.

Before enabling submissions, create the review-data branch and configure each
reviewer's token as described in [GitHub token review setup](docs/github-token-review.md).

This is a research workflow. It does not make legal, surveying, or
authoritative zoning determinations.

## Upload a map for intake

Upload only a small, authorized review copy that may be public; uploads to a
public repository are immediately public, even before the draft PR is reviewed.
Do not commit raw scans or restricted maps. The upload accepts one
`review-copy.png`, `review-copy.jpg`, `review-copy.jpeg`, or `review-copy.webp`
of at most 8 MiB and 100 million pixels. JPEGs containing EXIF metadata must
first be orientation-normalized and stripped of EXIF. Header and dimensions are
checked; a human must also check that the image opens and is the intended map.

1. On GitHub, create `maps/uploads/<map-id>/` using **Add file → Create new
   file** (for example, create `maps/uploads/example-map/.gitkeep`), then use
   **Add file → Upload files** inside that folder. Alternatively, use GitHub
   Desktop. IDs use 2–81 lowercase letters, numbers and hyphens.
2. Upload the review copy and, optionally, `intake.json` together in one commit
   to the default branch. Example optional metadata:

   ```json
   {
     "title": "Example zoning map",
     "placeName": "Example City, Example State",
     "mapDate": "1930",
     "source": { "title": "Example archive", "accessedAt": "2026-01-01" },
     "modernMapView": { "longitude": -85.61, "latitude": 42.88, "zoom": 12 }
   }
   ```

   Supply real source details and coordinates; the values above are examples.
   Omitted information is marked as not yet recorded. The optional coordinates
   only set the starting modern-map view; they do not align the maps or establish
   where individual landmarks belong.

3. The Action creates a draft PR with `map.json` and an intake Issue. Inspect
   the PR, verify the source, image, date, place and proposed map center, then
   mark it ready and merge it. The Issue's picker link works after Pages deploys.
   The Action avoids creating a duplicate Issue for a map ID; an existing Issue
   may need manual attention. If an upload changes while its PR is open, review
   and update or replace that PR. Failed or skipped uploads are reported in the
   Action run; fix them and rerun it.

An administrator must enable Actions and allow GitHub Actions to create pull
requests under **Settings → Actions → General → Workflow permissions**. Branch
protection still applies. Uploads in pull requests or non-default branches do
not run this automation until merged. This process does not identify the map's
location from its image or perform an automatic georeference.

GitHub's default Actions token does not trigger ordinary pull-request or push
workflows for the generated branch. Do not assume the draft PR has passed CI;
a human can update the branch to trigger checks before merging, or run the
appropriate checks explicitly where supported.

## Review workflow

1. Upload a permitted review copy using [image-upload intake](#upload-a-map-for-intake),
   add a small, authorized review copy and `map.json` under
   `maps/inbox/<map-id>/`, or stage them from Dropbox through a review PR.
   After a human merges the intake record to the default branch, the
   map-intake Action creates an Issue if one does not already exist, and the
   Pages Action deploys the picker.
   For an externally hosted or restricted map, create a Map intake Issue
   manually instead; this route does not add the image to the repository.
2. Ask Codex to make the first attempt. An operator finds the queued Issue,
   supplies the authorized historic image and appropriate modern evidence, and
   starts Codex manually. Codex identifies defensible landmark pairs, keeps
   independent checks separate, calculates a provisional fit and publishes a
   structured initial draft for the same Issue in the review-data branch. If evidence is insufficient,
   it reports what is missing instead of inventing a fit. See the
   [manual review guide](docs/manual-codex-review.md).
3. Select **Open Review Page** in the Issue. The unified workspace can preview
   the latest AI draft when its image and source match, and displays an overlay
   when the draft has a usable fit. Inspect its
   proposed landmarks, fit/check results and uncertainty, then explicitly apply
   the points as an unapproved draft if appropriate. Adjust points or place
   suggestion pins on the overlay to explain what needs attention. For a
   small-area suggestion, select **Ask Codex to assess a local warp here**
   when distortion may need local correction. The pin indicates an approximate
   area for investigation, not a warp boundary or approval.
   During a manually initiated review, Codex can return a provisional piecewise
   transformation and findings. The Page displays it as an AI draft beside the
   working alignment; use **Local warp** and **Affine baseline** to compare
   the displayed transformation and inspect independent checks before applying
   or submitting it. Submission uses the displayed transformation. Changing working points clears an applied warp
   and returns to an affine fit until a compatible warp is available.
   On reopening an Issue, the Page restores a submitted warp only if the image
   and point set can be verified. If they cannot be reconciled, it offers a
   retry or an explicit choice to continue with the current view.
   A local authorized review copy can also be opened in the Page using the Issue's
   map ID.
4. Select **Submit** to open the review options. In **Prepare a review round**, enter the Issue number and round. Select
   **Download review submission JSON** if you want a local copy. While the
   Issue is open, select **Submit review to Issue** with a repository-scoped
   GitHub token. This saves the exact versioned submission JSON in the review
   data branch and marks the Issue `changes-requested`. A
   green confirmation appears once both updates are confirmed. It posts no
   comment and does not upload the image. Point coordinates and
   suggestions in the repository are visible to its audience; check them before
   submitting. Optionally select **Ask AI to suggest its own landmark pairs**
   to request an alternative set for the manually initiated review. The Page
   calculates a provisional transform and QA from usable proposed points; a
   person must inspect and explicitly apply any replacement points. When an AI
   draft preview is displayed, a confirmation lets the reviewer submit its
   displayed points and current suggestion pins without applying or approving
   them as working points. If the image checksum is unavailable, the picker reports it;
   revision import requires a verified matching checksum. Submitting another
   round replaces the current submission file; earlier versions remain in Git
   history.
5. Keep the Issue open and ask Codex to review the submitted suggestions. Codex
   uses the exact current shared submission, authorized historic image and modern
   evidence to investigate the requested changes, revise the fit where supported,
   and report remaining questions. Submitting or closing an Issue does not send
   files to a chat or start Codex.
6. Codex prepares proposed point changes and notes for human review and
   publishes a numbered AI draft for the original Issue. For a shared-file
   submission, the draft and exact source are stored in the review-data branch;
   older legacy reviews may still use the Issue description. The Page
   can preview a verified draft as an overlay. Another draft replaces the
   current structured draft; prior repository versions remain in Git history.
   After confirming publication, an operator changes the Issue's state label
   from `queued` or `changes-requested` to `needs-review`; the publisher does
   not change the label itself.
7. Open the original Issue's picker link, or reload the Page if it is already
   open. The picker tries to load and preview the latest structured review
   automatically. Public Issues need no token; private
   Issues require a saved token with access. If automatic loading fails, use
   **Preview a proposed point revision** to retry or select the original
   submission and revision JSON files manually. Review the changes and QA
   before explicitly applying them as a draft. See
   [Manual Codex review queue](docs/manual-codex-review.md) and
   [Update the review Issue](docs/revision-issue-draft.md).
8. A human reviews the evidence, fit/check results, and uncertainty. If the
   review is complete, choose **Done / Approve** and explicitly confirm the
   displayed snapshot. The Page saves the points and suggestions, then marks
   the open Issue `approved`; it does not close the Issue, start processing, or
   establish historical zoning. Prepare a reviewed record under
   `maps/manifests/` separately before any later geoprocessing.

```text
Dropbox or repository intake and human-reviewed intake PR, when required
        ->
review copy and intake record on the default branch, with a queued map Issue
        ->
operator starts Codex for the first provisional fit
        ->
Codex publishes an initial draft for the same Issue in the review-data branch
        ->
human inspects the overlay and submits suggestions through Pages
        ->
operator starts Codex for a revised same-Issue draft
        ->
repeat human review and Codex revisions as needed
```

### Find a review for Codex

On a trusted computer signed in to GitHub CLI, list matching requests without
changing GitHub data:

```powershell
node scripts/review-queue.mjs list --repo OWNER/REPOSITORY
node scripts/review-queue.mjs list --repo OWNER/REPOSITORY --pending
node scripts/review-queue.mjs show --repo OWNER/REPOSITORY --issue 123 --map map-id
node scripts/review-queue.mjs show --repo OWNER/REPOSITORY --issue 123 --map map-id --out submission.json
node scripts/review-queue.mjs list --repo OWNER/REPOSITORY --closed
node scripts/review-queue.mjs show --repo OWNER/REPOSITORY --issue 123 --map map-id --closed
node scripts/review-queue.mjs show --repo OWNER/REPOSITORY --issue 123 --map map-id --closed --out submission.json
```

The queue examines at most 100 Issues and 500 comments per Issue. It does not
track whether an operator has already handled a request. A reviewer can ask
Codex to inspect a chosen Issue, but must make an authorized map image and
modern reference available for a visual review. The `--out` option writes the
exact saved submission for the revision handoff to a new file; it does not
overwrite an existing file. See the
[manual review guide](docs/manual-codex-review.md) for the complete process and
optional `--pending` filter.

Image-upload intake can create the queued Issue before its intake PR is merged.
The `--pending` list excludes a new map until its review image and manifest are
available on the default branch. Dropbox intake can create its Issue after the
reviewed PR is merged. An operator still starts every Codex review manually.

### Control-point roles

**Fit points** are the landmarks used to calculate the transform. Use at least
three well-distributed, non-collinear fit points across the sheet.

**Independent check points** are deliberately withheld from that calculation.
Their residuals test how well the transform predicts landmarks it did not use,
so the same landmark must not serve as both a fit point and a check point.

Fit and check points each have their own number sequence. The numbers and
colors match between the historic map, modern map and overlay.
Temporarily excluding a point does not renumber the others. A point being
moved is highlighted until its position is updated or the move is canceled.

Use **Overlay** after fitting to inspect each enabled pair. The map shows the
historic point's predicted location, the selected modern location and their
connecting residual. The quality-assurance panel retains fit and check RMSE,
coverage and warnings. Residual
lengths use EPSG:3857 projected metres, not measured ground distances. An
affine fit based on exactly three non-collinear fit points can have nearly zero
fit residuals without being accurate elsewhere, so keep independent checks
separate and investigate their errors.

The overlay legend identifies the hollow predicted historic location and
solid selected modern location. Drag either marker directly to adjust that
half of a pair. If both symbols are equally close to the click, the overlay's
preference chooses which moves; if different pairs overlap, select the intended
pair first.
The historic destination is mapped
back to a pixel on the source image using the current provisional fit. Moving a
fit point recalculates the transform, so the predicted marker may move again
after the drop. Check points remain separate from the fit. The **Move
historic** and **Move modern** controls remain available as an alternative to
dragging: select a point and then click its corrected position on the
corresponding map. Review the source and landmark rationale after any change;
moving a point does not approve it.

### Historic-map interaction

Use the toolbar over the historic map to select **Place** before clicking a
landmark, or **Move** to drag the scan without creating a point. **Fit** and
**Check** choose the next point's role and switch to placement mode. Use the
zoom buttons or scroll to zoom around the cursor, and rotate in quarter-turns
with **↻**. **Reset** restores the original view. Zoom and rotation change only
the display: stored historic coordinates, the fitted transform, and the
overlay remain in the map's native pixel space.
When using a mouse or other hovering pointer, the readout beside the cursor
shows the original image's x, y pixel coordinates, including while zoomed,
panned, or rotated. The original image's top-left pixel is the origin.
Keyboard users can focus the scan in **Move** mode and pan with the
arrow keys; hold Shift for a larger move.

To correct an existing pair in the workspace, select or drag its
numbered marker on either map. Its counterpart is highlighted on the other
map. A selected historic marker can also be nudged with the arrow keys; hold
Shift for a larger move. The controls below the maps appear when a marker is
selected and offer fit/check inclusion and **Move historic by click** / **Move
modern by click** alternatives. Select an excluded marker on the historic map
to include it again. Select **Cancel move** to leave a pending move
unchanged. The other side and the fit/check role stay the same; QA and the
provisional fit update after a move. Recheck the landmark and its source after
changing its position.

To remove a pair, select **Remove point** on the map (or **Remove** on the
historic map), then click its historic or modern marker. Both markers are
removed, and the provisional fit and QA update. Use **Undo removal** to restore
the most recently removed pair, or press Escape to cancel removal mode before
selecting a point. Removal affects the current browser draft; it does not erase
the source review or update the Issue until you submit another review.

Choose the next point's fit or independent-check role in the historic-map
toolbar. The Kentwood review copy includes a
precomputed, AI-assisted list of possible landmarks above the maps from a visual scan; those
suggestions and their modern counterparts require human verification and are
not added as control points. Other maps are not automatically scanned.

Once at least three usable fit points yield an affine transform, **Show
approximate historic extent** frames the full historic sheet on the modern
reference map. This is a provisional view based on the current fit, including
any margins on the sheet; the maps do not automatically synchronize their zoom
or pan. Check the fit with independent points before relying on it.

The default OpenFreeMap vector reference can also provide nearby road names and
possible geometric crossings for a review submission. Zoom in on the modern
map and center each point until the map finishes loading; the **Submit** popup
shows how many points have candidate data. The submission includes up to three
roads and three crossings for each of up to 20 captured points and marks the
others unavailable. Moving a modern point invalidates its previous capture.
Data comes only from already-loaded tiles and is incomplete; tile boundaries,
labels, road changes and bridges can make results misleading. These are
unverified modern reference suggestions, not evidence that a historic feature
matches. A configured raster or unsupported basemap does not provide these
candidates. Coordinates and nearby road names are shared with the Issue's
audience when the review is submitted.

Use **Side-by-side** to place or move corresponding points on the historic and
modern maps in one divided frame. Each map can be panned and zoomed separately.
Switch to **Overlay** in the same workspace to see the current
provisional fit when available; use the slider on the map to adjust its opacity without approving
landmarks, closing the Issue, or creating a reviewed processing artifact. The
map's left edge contains separately collapsible AI review findings, map
suggestions and reviewer pins. Local review images remain in the browser session.

When a verified AI revision is loaded, the map's **Displayed alignment**
controls let **AI draft preview** show its proposed overlay, points and QA in
the same workspace. **Your working points**
switches back to the current alignment. The preview is read-only: explicitly
apply an eligible draft before editing its points. If the current points differ
from the submitted review, the draft remains view-only until the mismatch is
resolved. Stale reviews are flagged and are not selected automatically.

Select **Pin** on the overlay, then click a location within
the historic scan and write a comment. For keyboard placement, use the map's
keyboard controls to move its center to the desired location, then focus
**Pin** and press Shift+Enter.
Saved pins and their comments appear in the map's **Map suggestions** dropdown,
while numbered markers remain on the map. The review dropdowns stay open when
you select a finding or pin. Select a dropdown entry or a map marker to edit or delete
its note. Use **Connect to…** beside a saved suggestion to link it to another;
both entries show the connection and a line joins the pins on the overlay.
Use **Unlink** to remove the connection. Links are included in the submitted
review data; deleting a pin removes its connections. Save or cancel an open note before sharing. The pin is tied to the
original historic image using the current provisional fit. Recheck its position
after changing the fit. A note can contain
up to 2,000 characters, and a map can have up to 100 pins. When browser storage
is available, saved repository-map pins remain in this browser profile for the
map and Issue. Their comments are stored as entered, so do not put secrets in
them. Local review-image pins last only for the current page session. Recheck
pin locations if a source image is replaced; a matching URL and image size do
not prove the image is unchanged.

The picker can load a structured AI review from the original Issue. It also
supports older follow-up Issues and a source Issue with exactly one linked
follow-up in the same repository. It checks the map, source submission and
image before showing **AI review findings** in the map toolbar. The source submission's
reviewer pins appear in their own dropdown, with orange markers; AI findings
use purple markers. These source snapshots are not restored as editable overlay pins.
If current points differ from the review, markers stay at
the reviewed draft's historic image positions and do not change the current
points. If the points match an unchanged review, point markers follow the
current point. Finding text describes the imported review and can become stale
after edits. Map-wide findings have no marker. Selecting
a located finding centers the map on it. Findings are unapproved and last for
the Page session; the picker attempts to reload the review on a new visit. The revision must contain
structured findings; ordinary prose is not automatically converted to pins.

Use the checkbox beside an AI finding to mark it complete. These marks are
specific to the map, Issue and AI revision; a later revision starts unchecked.
For repository maps they are saved in the current browser when storage is
available. Marks for local review images last only for the current session.
They are not sent to GitHub or other reviewers and do not approve a landmark.

**Download overlay PNG** saves the currently visible map,
including the historic overlay, point markers and reference-map attribution.
Pan, zoom and adjust the display before downloading. The PNG is a visual review
image, not a georeferenced raster or an editable point record; precise
readjustment also needs the source map and landmark coordinates. Downloading
does not upload the image or change the Issue.

Repository-map control points persist in the current browser's local storage.
For a local review image, control points are kept only in the current page
session and are lost when the page reloads or the tab closes. **Download point
data JSON** saves the completed pairs, roles, fit and QA results locally for
sharing. It does not include the source image or automatically upload anything;
share the image separately when authorized. Coordinates, labels and notes can
be sensitive, so review the file before sharing. This point-data JSON alone
cannot be imported back into the picker.

**Prepare a review round** can also download a versioned draft submission containing
the point data, Issue number, review round, and an image checksum when
available. Suggestion pins can be marked **Small area** or **Entire map**.
For an entire-map suggestion, the pin is an editing anchor rather than the
location of a specific problem. Older pins without a scope are treated as small
area suggestions. Their comments, scope and native image-pixel
locations are included in the draft, with links and some credential-like text
redacted; inspect it and do not enter secrets. A separate local command can
upload the JSON to a Dropbox review
folder. For public-safe data, **Copy Issue review request** prepares a textual
record that the reviewer can paste into the Issue for a manual Codex review.
The optional Codex landmark-record review Action is separate and reviews text
only; it does not inspect the map image or produce an overlay. Public Issues
and workflow outputs can expose the point coordinates and notes. See
[Draft handoff for AI review](docs/review-handoff.md) and
[Codex Issue assistance](docs/codex-issue-assist.md) for setup and limitations.
An operator can find matching requests with the read-only GitHub CLI queue and
inspect a downloaded draft and optional source image using the commands in
[Manual Codex review queue](docs/manual-codex-review.md). The queue identifies
review Issues on open Issues or, with `--closed`, human-closed Issues. It may
include requests already handled and is not a durable notification queue.
The same guide explains loading a revision from GitHub or using two
local files: the exact review submission JSON is needed to verify a compatible
AI revision. A fresh-session import requires no current points and does not
restore the source suggestion pins.
The earlier experimental hosted-helper service and dedicated review chat are
not deployed or required for this token-based workflow; see
[Experimental review submission service](docs/review-service-integration.md).

Review continues on the existing map Issue. A human decides whether and when
to close an Issue. Selecting **Overlay** changes the local map view; it does
not post to GitHub, start Codex, close the Issue, or load an AI revision. Earlier
follow-up Issues remain supported; if their source submission is no longer
available, provide both JSON files separately.

**Submit review to Issue** uses a reviewer-supplied GitHub token to save review
data to the review-data branch and mark the Issue `changes-requested`. It posts
no comment, does not upload the historic map, and does not start Codex, approve
a map, or close the Issue. GitHub updates the file and label separately;
if an update fails or its result is uncertain, inspect both before trying
again. GitHub tokens are sensitive:
see [GitHub token review setup](docs/github-token-review.md) for scope, local
storage, and failure-handling details. The earlier hosted helper is retained
as an inactive experiment; it is not required.

The overlay defaults to a transparent light background so darker historic
features can be compared with the modern map. This display can also hide pale
colors or details; use **Historic map display** on the map to switch to **Original translucent
scan** and examine the complete source image. Adjust **Opacity**
from 0% (modern map only) to 100% to compare the layers.

## GitHub Pages deployment

[`.github/workflows/deploy-pages.yml`](.github/workflows/deploy-pages.yml)
builds and deploys the static picker from the default branch. It runs
`pnpm run public:check` and `pnpm run check` before publishing `dist/`, and
uses GitHub's configured Pages base path so project-site asset links work.

Enable it once in **Settings → Pages → Build and deployment**, choosing
**GitHub Actions** as the source. The default project-site URL is:

```text
https://<owner>.github.io/<repository>/
```

The map-intake Action derives that URL and adds
`?map=<map-id>&issue=<issue-number>` to each new Issue. If a
`PICKER_REVIEW_URL` repository variable is already configured, it takes
precedence: remove it or set it to the verified Pages base URL to use Pages for
future Issues. `PAGES_REVIEW_URL` is a fallback for compatibility. These are
variables, not secrets; do not put tokens, credentials, or private URLs in them.

Existing Issues are intentionally not rewritten. After Pages is live, their
reviewer can open the same URL pattern manually, or a maintainer can update the
Issue body with the Pages link.

## Public versus private map material

```text
maps/inbox/      Intake metadata and small review copies deployed with GitHub Pages
maps/manifests/  Reviewed control-point and transform records
maps/processed/  Documentation for generated outputs; large artifacts stay outside Git
maps/templates/  Copyable map.json template
```

The Pages build copies `maps/inbox/` into the static site so a direct Issue
link can open the repository review copy. Therefore every review image placed
there is available to the audience permitted to view the GitHub Pages site. In
a public repository with a public Pages site, it is public. Do not put archival
scans, TIFFs, PDFs, COGs, tiles, MBTiles, GeoPackages, restricted maps, or
credentials in that folder or ordinary Git history.

For a notice containing multiple map panels, an intake may set the optional
`reviewDisplayHeightPx` to the height in source pixels of a top-aligned review
region. The picker displays and overlays only that region, while preserving
the full source image, its checksum, and original point coordinates. For example,
Norwalk uses its upper proposed-zoning panel; the lower existing-zoning panel
would require a separate fit.

Use a private Issue attachment or an approved storage location when the map
cannot be exposed to the Pages audience. A reviewer can load an authorized
local image through the picker without uploading, committing, or sending that
image to GitHub Pages.

Run `pnpm run public:check` before deployment; it validates the small inbox
bundle contract. A reviewer must still verify authorization, provenance, and
suitability before merging a map.

## Dropbox intake (manual, review-first)

A Dropbox delivery can stage a small, authorized review copy into a pull
request instead of adding a map by hand. The workflow uses a Dropbox App Folder
with read-only scopes, validates exactly one `map.json` and one PNG, JPEG, or
WebP review image, records Dropbox provenance, then opens a PR. A human must
review and merge that PR before the normal map-intake Action creates an Issue.

The original scan stays in Dropbox. Do not use this path for TIFFs, PDFs, COGs,
tiles, restricted scans, or other material prohibited from ordinary Git
history. See [Dropbox map intake](docs/dropbox-intake.md) for setup and run
instructions.

GitHub Pages is static and is not a Dropbox webhook receiver. The retained
[`render.yaml`](render.yaml) is an optional experiment, not a deployed Dropbox
receiver or a requirement for the Pages review workflow.

## Reference basemap

The picker defaults to the no-key OpenFreeMap Liberty style rather than the
public OpenStreetMap Standard tile server. It is an orientation aid, not an
authoritative source. For durable research, configure an approved map provider
or municipal WMS/WMTS layer and retain the required attribution.

`VITE_REFERENCE_STYLE_URL` can set a public HTTPS MapLibre style URL.
Alternatively, set both `VITE_REFERENCE_TILE_URL` and
`VITE_REFERENCE_TILE_ATTRIBUTION` for an approved public raster source. These
variables are delivered to the browser, so they must never contain API keys,
tokens, or other credentials. See [`.env.example`](.env.example).

## GitHub setup required once

1. In repository Settings, Actions, General, allow workflows to receive the
   permissions they request. The map-intake workflow needs `issues: write` so
   it can create Issues and labels.
2. In repository Settings, Pages, select **GitHub Actions** as the deployment
   source and configure the site's visibility/access to match the review-copy
   policy.
3. Enable branch protection or a ruleset for the default branch, including the
   Quality check and human PR review.
4. If `PICKER_REVIEW_URL` is already configured, remove it or set it to the
   verified Pages base URL so future Issues do not keep using an old host. If it
   is unset, the `PAGES_REVIEW_URL` fallback or standard Pages URL is used.
5. Optional: the manual Codex landmark-record reviewer needs an
   `OPENAI_API_KEY` Actions secret before it can run. It is disabled by default
   and never runs on an Issue, push, or pull-request event. It requires a
   compatible landmark record manually pasted into the Issue. See
   [`docs/codex-issue-assist.md`](docs/codex-issue-assist.md).
6. Optional: configure the protected `dropbox-intake` environment and its three
   Dropbox OAuth secrets to use the manual Dropbox-to-review-PR workflow. See
   [`docs/dropbox-intake.md`](docs/dropbox-intake.md).

## Current capabilities

- Map intake folders and metadata template
- Automatic Issue creation for map records added to the default branch
- GitHub Pages static landmark picker for repository review copies
- Manual Map intake Issue form for externally hosted maps
- Manual Dropbox-to-review-PR intake for small authorized review copies
- Browser-only opening of authorized private Issue attachments or local review images
- Optional, manual-only Codex landmark-record completeness review
- Side-by-side historic and modern-map control-point selection
- Separate fit and independent check points
- Affine-fit residual comparison, RMSE, coverage warnings, and provisional overlay review
- Local download of overlay images, draft point data, and review submission JSON
- Reviewer-initiated shared review-file updates and Issue labels using a GitHub token
- On-demand lookup of matching open or closed review Issues using GitHub CLI
- Manual preview and draft import of compatible AI point revisions
- AI finding markers and notes alongside the point comparison
- Numbered AI drafts on the original Issue, with explicit publication
- Browser-local repository-map point storage (local-file sessions are temporary)

## Important limitations

Historical zoning research needs more than a map overlay. A supported finding
should include the historical location or parcel, jurisdiction at the requested
date, ordinance version, adopted map, source citations, documented spatial
uncertainty, and human review.

The picker can copy an Issue-formatted draft review, but it cannot export a
reviewed processing manifest. Point-data JSON and AI revisions are drafts, not
reviewed processing records. The planned geoprocessing and authoritative
property or zoning lookup are not an automated end-to-end workflow.

The application is a research aid, not legal advice, a survey, or an
authoritative zoning determination.

## Before making the repository public

Making the repository public exposes its complete Git history, Issues, Actions
logs, and every review image in `maps/inbox/` deployed by GitHub Pages.
Follow [`docs/public-release-checklist.md`](docs/public-release-checklist.md)
before changing visibility. A revert cannot make material that has already been
copied or cached private again.

## Developer commands

Node.js 22.13 or newer and pnpm 11 are required for local development.

```powershell
corepack enable
pnpm install
pnpm dev
pnpm run check
pnpm run public:check
```

`pnpm dev` serves the picker locally (normally at
`http://localhost:5173/`) with the repository inbox assets. It is for local
development only; the deployed GitHub Pages picker uses its own Pages URL.
To test direct Issue labeling locally, set the public `VITE_GITHUB_REPOSITORY`
variable to `owner/repository` as described in [`.env.example`](.env.example).
The Pages workflow supplies that repository name automatically. Never put a
token in this variable or any other build configuration.

For architecture, retention, research, public-release, and optional
Codex-assistance guidance, see [`docs/architecture.md`](docs/architecture.md),
[`docs/data-policy.md`](docs/data-policy.md),
[`docs/github-issue-workflow.md`](docs/github-issue-workflow.md),
[`docs/research-scope.md`](docs/research-scope.md),
[`docs/public-release-checklist.md`](docs/public-release-checklist.md),
[`docs/public-repository-access.md`](docs/public-repository-access.md), and
[`docs/codex-issue-assist.md`](docs/codex-issue-assist.md).
