# Prepare a follow-up review Issue

After the manual Codex review produces a compatible revision JSON, prepare a
human-reviewable Issue body using the **exact original review submission** and
the revision file:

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
The read-only review queue lists Issues only after a matching review-request
comment is posted. The map ID field is a routing hint, not proof of provenance.

The draft reports proposed coordinates and notes, source Issue and round,
checksums, unchanged omitted points, and the need for human inspection. The
generator validates the revision's point IDs, roles, coordinates, submission
checksum and recorded image digest. It does **not** inspect an image, verify that
it was originally displayed, recompute residuals, or assess correctness. The
Issue does not contain the image or the files needed by the picker. Share the
exact original submission, revision JSON, and authorized image separately
through a suitable channel. A recipient can use the picker's manual revision
preview to load the files against the same source map and source points. Confirm
the follow-up Issue's relationship to the original Issue independently. Source
suggestion pins are not restored in a fresh picker session; consult the
original submission for them.

Credential detection is best effort; always inspect the result. The body
contains location data and AI notes. An Issue on a public repository is public.
