# Update the review Issue

After a manual Codex review produces a compatible revision JSON, publish it to
the **same open Issue** that contains the reviewer's submission. The updater
validates the Issue, map, submission and revision; it does not assess the
accuracy of the proposed alignment or approve it.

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

The Issue shows **AI review — draft 1**, then draft 2, and so on. The count
tracks AI drafts published by this workflow, not the reviewer's manually
entered round number. Earlier separate Issues are not automatically counted.
Re-running the latest identical revision does not increment the count. The
latest draft and the exact submission it used are available to the picker;
earlier drafts are retained in a machine-readable archive in the Issue body.
If a newer reviewer submission is present, the picker warns that the latest
AI draft predates it. The historic image is not uploaded by this command.

The command leaves the Issue open and does not change labels, approve points,
or start processing. After confirming the update, an operator should change
the Issue's state label from `changes-requested` to `needs-review` so it no
longer appears in the pending AI-review queue. The reviewer can open the
existing Issue's picker link, inspect the proposed revision and findings, and
explicitly apply the revision as a draft. Their next submission can mark the
Issue `changes-requested` again.

The entire Issue description must stay within 60 KB. The updater refuses an
oversized update rather than dropping draft history. If it cannot proceed,
preserve the history in an authorized location and review the Issue manually.
It checks for changes immediately before writing and confirms the result, but
GitHub does not provide an atomic compare-and-set for Issue descriptions;
avoid concurrent edits during publication. If a write cannot be confirmed,
inspect the Issue before retrying.

Older follow-up Issues remain supported by the picker; their relationship to
the source Issue and availability of the exact original submission must still
be checked. The legacy offline `prepare-review-issue.mjs` command remains
available for those cases; new reviews should use the same-Issue workflow.
