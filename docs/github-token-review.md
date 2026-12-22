# Marking reviews from GitHub Pages

A reviewer can save review data to an existing map Issue's description and
mark the Issue `changes-requested` directly from the Pages picker. This is an
explicit human action. It does not post a comment, upload the map image, start
Codex, approve a map, create a new Issue, or close the Issue.

## Create a GitHub token

1. In GitHub, open **Settings → Developer settings → Personal access tokens →
   Fine-grained tokens**, then choose **Generate new token**.
2. Choose the repository's owner as the resource owner, limit repository
   access to `map-georeference-pipeline`, and set an expiration date. Grant
   **Issues: Read and write**; GitHub supplies **Metadata: Read**. GitHub
   applies the token owner's actual repository access as well. See GitHub's
   [personal access token instructions](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens).
3. Copy the token into the picker's GitHub token field and select **Save token**.
   Never put the token in an Issue, chat, map metadata, a file, a URL, or a
   repository or Pages build variable.

The token is saved in browser local storage for the picker origin. The same
browser profile can reuse it across maps, tabs, and browser restarts. It is not
automatically shared with other browsers, profiles, or devices. Use **Forget
token** to remove the saved token, or clear the site's browser storage; closing
the tab or browser does not normally remove it. Removing the local copy does
not revoke the token: revoke it in GitHub Settings to invalidate it.

Local storage is not a security vault. Scripts running on the same Pages
origin, a compromised page, and browser extensions with suitable access may
read the token; masking its field does not protect the stored value. Use a
dedicated, narrowly scoped, expiring token and a trusted device. `Issues: Read
and write` gives a token more power than just marking an Issue, including
other Issue operations allowed to its owner.

Fine-grained token availability depends on repository ownership and the
reviewer's GitHub access. A repository owner or administrator may need to
grant access or approve a token. The picker cannot give a reviewer permissions
they do not already have.

## Mark a review Issue

1. Open the existing Issue's picker link, identify fit and independent check
   points, and inspect the provisional overlay. Add location-specific
   suggestion pins if needed.
2. In **Prepare a review round**, confirm the Issue number and round. The
   submission includes the point pairs and suggestion pins. Check them before
   sharing; they will be visible to the Issue's audience, and public Issues are
   public. Supply the authorized historic image and modern reference through
   an appropriate channel when needed. The image is not included in the JSON.
3. Enter and save the token, then explicitly select **Submit review to Issue**.
   The picker checks that the open Issue identifies the same map, saves a
   readable summary and exact versioned submission JSON in its description,
   and attempts to update the state label. It posts no comment and does not
   upload the map image. The final Issue body is limited to 60 KB. If the
   picker reports that the image checksum is unavailable, the submitted draft
   cannot be used for revision import; resolve the image access issue and
   submit a new draft with the checksum before preparing a revision. A later
   submission replaces the previous marked review section, so extract or
   retain the exact earlier submission before replacing it if needed later.
4. A trusted operator starts Codex manually using the
   [manual review queue](manual-codex-review.md). A human reviews its draft
   and decides how to proceed. The queue can extract the exact Issue submission
   for the revision handoff; a separately downloaded JSON may have a different
   timestamp and checksum. The picker attempts to load a compatible numbered
   AI draft from the same Issue automatically. A reviewer can preview and
   explicitly apply it, or use the original submission and revision files.

The status label must exist in the repository. New intake processing creates
the review-state labels. If an older Issue lacks them, an administrator can
run the map-intake workflow on the default branch or create the missing labels
in GitHub before marking the Issue.

The description and labels are updated in separate GitHub requests. If an
update fails or its result is uncertain, inspect the Issue description and
labels on GitHub before explicitly trying again. A label is a queue signal,
not proof that the image was shared, Codex ran, or the review was approved.
GitHub does not provide an atomic compare-and-set for these updates, so
concurrent edits can still conflict; coordinate with other reviewers and
inspect the resulting Issue after submission.

The copy-and-paste option remains available for a separate, deliberate manual
comment when appropriate for the Issue's audience. Coordinates and notes in a
public Issue are public. Browser or network restrictions, an expired token, an
Issue/map mismatch, a missing label, or insufficient GitHub permission can
prevent direct labeling. Errors do not grant permission to approve, close, or
process a map.
