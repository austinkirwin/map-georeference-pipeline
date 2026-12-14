# Prepare a follow-up review Issue

After the manual Codex review produces a compatible revision JSON, prepare a
human-reviewable Issue body using the **exact original review submission** and
the revision file. If the source Issue was submitted from the picker, extract
the saved submission with `review-queue.mjs show --out` as described in the
[manual review guide](manual-codex-review.md). It writes the validated saved
bytes to a new file without overwriting an existing file. A separately
downloaded JSON may have a different timestamp and checksum. For other manual
handoffs, use the exact submission file originally reviewed:

```powershell
node scripts/prepare-review-issue.mjs --submission "C:\path\submission.json" --revision "C:\path\revision.json" > review-issue-draft.md
```

The command runs locally and does not create an Issue, upload files, make a
commit, close anything, approve a map, or contact GitHub. Review the output for
accuracy, credentials, sensitive information, and whether the intended Issue's
audience can see its coordinates and comments. When authorized, create an Issue
manually or ask Codex to create it using the reviewed body. Use a descriptive
title such as `[Map intake]: AI georeference review: <map-id> (round <number>)`.
Apply the `map:intake` and `queued` labels when appropriate; a reviewer can
later submit feedback from the picker, moving it to `changes-requested`.
The read-only review queue can find Issues marked `changes-requested`; the
map ID field is a routing hint, not proof of provenance. The label does not
itself contain the review data. New picker submissions save that data in the
Issue description; other handoffs may still require separate files.

The draft reports proposed coordinates and notes, source Issue and round,
checksums, unchanged omitted points, and the need for human inspection. The
generator validates the revision's point IDs, roles, coordinates, submission
checksum and recorded image digest. It does **not** inspect an image, verify that
it was originally displayed, recompute residuals, or assess correctness.

The generated Issue description contains the exact revision JSON in a bounded
machine-readable section, together with the source Issue number and revision
checksum. It does not contain the original submission or historic image. A
recipient needs the source Issue's exact submission and the authorized image to
verify and preview the revision in the picker; if the source Issue has changed,
provide the original submission separately. Confirm the follow-up Issue's
relationship to the original Issue independently. Source suggestion pins are
not restored in a fresh picker session; consult the original submission for them.

After creating the follow-up Issue, open the GitHub Pages picker. In the
launcher, enter the same map ID and the **new follow-up Issue number**, then
open the repository copy or an authorized local copy. In **Preview a proposed
point revision**, choose **Load review from this Issue** to retrieve the draft
and its source submission through the GitHub API. Verify the source/follow-up
relationship, review the preview, and explicitly apply the result as a draft.
The follow-up Issue number is not available when the offline draft is created;
the generated Issue therefore does not assume a direct link to it.

Credential detection is best effort; always inspect the result. The body
contains location data and AI notes. An Issue on a public repository is public.
