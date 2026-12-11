# Posting reviews from GitHub Pages

A reviewer can post a landmark review and mark its existing map Issue
`changes-requested` directly from the Pages picker. This is an explicit human
action. It does not start Codex, approve a map, create a new Issue, close the
Issue, or upload the historic map image.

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
and write` gives a token more power than just posting this review, including
other Issue operations allowed to its owner.

Fine-grained token availability depends on repository ownership and the
reviewer's GitHub access. A repository owner or administrator may need to
grant access or approve a token. The picker cannot give a reviewer permissions
they do not already have.

## Post a review

1. Open the existing Issue's picker link, identify fit and independent check
   points, and inspect the provisional overlay. Add location-specific
   suggestion pins if needed.
2. In **Prepare a review round**, confirm the Issue number and round. Review
   what is appropriate for the Issue's audience: point coordinates, labels,
   notes and suggestions posted to a public Issue are public.
3. Enter and save the token, then explicitly select **Post review to Issue**.
   The picker checks that the open Issue identifies the same map, posts the
   draft comment, and attempts to update the state label. The image is not
   included. Share an authorized image and modern reference separately when
   Codex needs to inspect the alignment.
4. A trusted operator starts Codex manually using the
   [manual review queue](manual-codex-review.md). A human reviews its draft
   and decides how to proceed. The reviewer can manually preview and apply a
   compatible revision using the original submission and revision files; the
   picker does not fetch revisions automatically.

The status label must exist in the repository. New intake processing creates
the review-state labels. If an older Issue lacks them, an administrator can
run the map-intake workflow on the default branch or create the missing labels
in GitHub before posting.

GitHub creates comments and changes labels through separate requests. If the
comment posts but a label change fails, correct the labels in GitHub without
posting the comment again. If the result of the comment request is uncertain,
check the Issue before explicitly trying again. The picker never silently
retries a comment. Session-storage warnings cannot coordinate retries across
different tabs or devices; a missing comment at one instant does not prove a
delayed request cannot still complete. Review the Issue and use judgment.

The copy-and-paste option remains available. Browser or network restrictions,
an expired token, an Issue/map mismatch, a missing label, or insufficient
GitHub permission can prevent direct posting. Errors do not grant permission
to approve, close, or process a map.
