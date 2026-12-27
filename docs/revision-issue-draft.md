# Update the review Issue

After a manual Codex review produces a compatible revision JSON, publish it to
the **same open Issue**. For the first draft, use the explicitly AI-created
initial context from the [manual review guide](manual-codex-review.md); later
drafts use the current human submission. The updater
validates the Issue, map, submission and revision; it does not assess the
accuracy of the proposed alignment or approve it.

When a reviewer has requested AI-proposed landmark pairs, a revision can carry
an alternative point set for explicit preview and application in the Page;
see the [manual review guide](manual-codex-review.md). The exact submission
must include that request.

On a trusted computer, authenticate the GitHub CLI with access to the
repository. Extract the exact Issue-body submission as described in the
[manual review guide](manual-codex-review.md). A separately downloaded JSON
may have different bytes and a different checksum. First prepare a copy of the
updated Issue description for inspection. If the Issue is closed, a human
must reopen it before using this updater:

```powershell
node scripts/update-review-issue.mjs --repo OWNER/REPO --issue NUMBER --submission submission.json --revision revision.json --out review-update.md
```

The output file must not already exist. The command reads GitHub but does not
write to it. Inspect the proposed text, coordinates and notes for accuracy,
secrets and information inappropriate for the Issue's audience. A public
Issue is visible to everyone. When ready, explicitly publish the update:

```powershell
node scripts/update-review-issue.mjs --repo OWNER/REPO --issue NUMBER --submission submission.json --revision revision.json --apply
```

The updater places **Open Review Page** at the top, linked to the map and
Issue. It uses the repository's standard GitHub Pages URL by default. For a
custom deployment, pass `--picker-url https://example.org/path/` to both
commands, or set `PICKER_REVIEW_URL` (or `PAGES_REVIEW_URL`) in the local
environment. The updater does not read GitHub Actions repository variables.
It refuses an existing header that does not match the configured destination,
map and Issue; verify the link rather than trusting an unexpected address.

The Issue shows **AI review — draft 1**, then draft 2, and so on. The count
tracks AI drafts published by this workflow, not the reviewer's manually
entered round number. Earlier separate Issues are not automatically counted.
Re-running the latest identical revision does not increment the count. The
latest draft and the exact submission it used are available to the picker;
publishing another draft replaces the previous AI findings and revision in the
Issue description. The counter remains visible without storing earlier drafts
there. GitHub may still retain prior edits in its own Issue history.
If a newer reviewer submission is present, the picker warns that the latest
AI draft predates it. The historic image is not uploaded by this command.

Existing numbered draft sections are replaced, including any old embedded
archive. A complete, unmodified legacy review created by the offline generator
can also be replaced. If it used an earlier submission, provide that exact
file with `--legacy-submission FILE` to both commands so the updater can
verify the old section before removing it. If a legacy bundle or free-form
review has ambiguous boundaries or human edits, the updater stops for manual
inspection instead of deleting unrelated content or publishing a conflicting
revision. Once those conflicts are resolved, future updates replace the marked
AI review section normally.

The command leaves the Issue open and does not change labels, approve points,
or start processing. After confirming the update, an operator should change
the Issue's state label from `queued` (first draft) or `changes-requested` to `needs-review` so it no
longer appears in the pending AI-review queue. The reviewer can open the
existing Issue's picker link, inspect the proposed revision and findings, and
explicitly apply the revision as a draft. Their next submission can mark the
Issue `changes-requested` again. If the picker was already open, reload it or
use **Load review from this Issue** to retrieve the latest revision. Findings
must be included in the structured revision to appear as markers in the Page.

The entire Issue description must stay within 60 KB. The updater refuses an
oversized update; if it cannot proceed, review the Issue manually.
It checks for changes immediately before writing and confirms the result, but
GitHub does not provide an atomic compare-and-set for Issue descriptions;
avoid concurrent edits during publication. If a write cannot be confirmed,
inspect the Issue before retrying.

Older follow-up Issues remain supported by the picker; their relationship to
the source Issue and availability of the exact original submission must still
be checked. The legacy offline `prepare-review-issue.mjs` command remains
available for those cases; new reviews should use the same-Issue workflow.
