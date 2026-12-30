# Marking reviews from GitHub Pages

An explicit reviewer submission saves a JSON file on the repository's
`georeference-review-data` branch, then marks the existing Issue
`changes-requested`. A Codex operator starts the review manually. The picker
does not post a comment, upload the historic image, approve a map, close the
Issue, or start Codex. The separate **Done / Approve** action records an
explicit human decision as described below.

## One-time repository setup

A repository administrator must create a branch named
`georeference-review-data` from the default branch before reviewers submit.
For example, on GitHub open the repository's branch selector, enter
`georeference-review-data`, and choose **Create branch** from the default
branch. Keep this branch outside the map intake paths. Branch rules must allow
authorized reviewers to write their review files; a protected branch may
reject the Page's direct writes. Do not put service credentials in the branch.

The Page stores a submission at
`reviews/<map-id>/issues/<issue-number>/submission.json`. Later shared AI
drafts use `ai-draft.json` in the same directory. The files and all prior
versions in Git history are visible to everyone with repository access. In a
public repository they are public even if later deleted. Review coordinates,
labels and comments before submitting; do not include credentials or restricted
information. The historic image is not included.

## Create a GitHub token

1. In GitHub, open **Settings → Developer settings → Personal access tokens →
   Fine-grained tokens**, then choose **Generate new token**.
2. Choose the repository owner, restrict access to this repository, and set an
   expiration date. Grant **Issues: Read and write** and **Contents: Read and
   write**; GitHub supplies **Metadata: Read**. Contents write can change
   repository files and branches within the token owner's actual access, not
   just review files. Use a dedicated, narrowly scoped token. See GitHub's
   [personal access token instructions](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens).
3. Enter the token in the picker and select **Save token**. Never put it in an
   Issue, chat, map metadata, repository file, URL, or build variable.

The token stays in browser local storage for this picker origin and is sent
only to GitHub's API. It persists across tabs and browser restarts until you
select **Forget token** or clear site data. Scripts on that origin and browser
extensions may be able to read it; masking the input does not protect stored
credentials. Forgetting a token does not revoke it: revoke it in GitHub
Settings to invalidate it. An administrator may need to grant a reviewer
access or approve their token.

## Submit a review

Open the map's existing Issue and its **Open Review Page** link. Review the
points, fit/check results and overlay; add suggestion pins if needed. In
**Submit**, confirm the Issue number and review round, then select **Submit
review to Issue**. The Page verifies the Issue and map, saves the review file,
confirms its contents, and attempts to update the label. The file write and
label update are separate requests. If the result is incomplete or uncertain,
inspect both the file and Issue before retrying. If another reviewer changed
the saved file after the Page loaded, reconcile their work before retrying.
The shared submission is not automatically restored as editable browser points
when the Page opens. Inspect the latest draft and coordinate with other
reviewers: a file version check detects changes after the Page loaded, but it
does not establish that the browser's existing points reflect that file.

The Page reports when the image checksum is unavailable; a revision import
requires a matching checksum. Share an authorized historic image separately
when needed. The label is a queue signal, not proof that Codex ran or a human
approved the result. Existing Issue-body drafts remain supported; the new
workflow does not delete their data or unrelated Issue notes. See the
[manual review guide](manual-codex-review.md) for the operator workflow.

## Complete a review

After reviewing the displayed map, points, sources, independent checks, and
uncertainty, select **Done / Approve** and explicitly confirm the decision.
The Page saves and verifies the displayed points and suggestions, including
the review-image checksum, before marking the Issue `approved`. GitHub's
commit and Issue events identify the account that performed each action. This
is a human review decision, not a zoning determination; it does not close the
Issue or start processing. The checksum describes the image bytes fetched for
approval; if a source changed, those bytes may differ from the image displayed
earlier, so verify the source and review copy.

The file and label are separate GitHub writes, not an atomic transaction.
Coordinate with other reviewers and inspect both if the Page reports an
incomplete result. A later repository edit can make a label stale, so verify
the saved file and history before relying on the label. To resume work on an
approved Issue, remove its `approved` label on GitHub before submitting a new
snapshot; the Page refuses to replace the file while the label remains.

If GitHub denies the file write, check that the token is unexpired, selects
this repository and has **Contents: Read and write** and **Issues: Read and
write**. Also check whether a branch rule blocks direct writes to
`georeference-review-data`. If a network error makes the result uncertain,
download the review submission JSON before reloading, then inspect both the
repository file and the Issue label before retrying. A successful file write
and the label update are separate operations.
