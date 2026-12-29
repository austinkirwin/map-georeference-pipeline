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
repository. Extract the exact current submission as described in the
[manual review guide](manual-codex-review.md). A separately downloaded JSON
may have different bytes and a different checksum. First prepare a copy of the
proposed review update for inspection. If the Issue is closed, a human
must reopen it before using this updater:

```powershell
node scripts/update-review-issue.mjs --repo OWNER/REPO --issue NUMBER --submission submission.json --revision revision.json --out review-update.json
```

For a legacy submission saved only in an Issue body, first verify
that no newer shared submission exists and pass `--legacy-issue-body` to both
commands. A missing or inaccessible review-data file otherwise stops the
publisher rather than silently treating an older Issue draft as current.
New initial AI contexts also publish to the review-data branch, without
creating or impersonating a human submission.

The output file must not already exist. The command reads GitHub but does not
write to it. For a shared submission, the output is the repository JSON bundle
and contains base64-encoded source and revision bytes; inspect the original
submission and revision JSON files as well. Inspect the proposed coordinates and notes for accuracy,
secrets and information inappropriate for the Issue's audience. A public
Issue is visible to everyone. When ready, explicitly publish the update:

```powershell
node scripts/update-review-issue.mjs --repo OWNER/REPO --issue NUMBER --submission submission.json --revision revision.json --apply
```

The updater verifies **Open Review Page** at the top, linked to the map and
Issue. It uses the repository's standard GitHub Pages URL by default. For a
custom deployment, pass `--picker-url https://example.org/path/` to both
commands, or set `PICKER_REVIEW_URL` (or `PAGES_REVIEW_URL`) in the local
environment. The updater does not read GitHub Actions repository variables.
It refuses an existing header that does not match the configured destination,
map and Issue; verify the link rather than trusting an unexpected address.

The Page identifies **AI draft 1**, then draft 2, and so on. The count
tracks AI drafts published by this workflow, not the reviewer's manually
entered round number. Earlier separate Issues are not automatically counted.
Re-running the latest identical revision does not increment the count. The
latest draft and the exact submission it used are available to the picker.
The latest structured draft is saved in the review-data branch as
`ai-draft.json`; older legacy reviews can still use the Issue description.
GitHub retains earlier repository versions in Git
history and may retain prior Issue edits in its own history.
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

Legacy Issue-body updates are limited to 60 KB. Shared-file submissions use a
separate bounded repository file instead. The updater checks for conflicting
changes and confirms the result, but Issue and file writes cannot be atomic;
avoid concurrent edits during publication. If a write cannot be confirmed,
inspect the Issue and shared files before retrying.

Older follow-up Issues remain supported by the picker; their relationship to
the source Issue and availability of the exact original submission must still
be checked. The legacy offline `prepare-review-issue.mjs` command remains
available for those cases; new reviews should use the same-Issue workflow.
