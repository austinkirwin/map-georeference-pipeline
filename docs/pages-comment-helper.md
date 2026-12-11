# Posting review comments from GitHub Pages

> **Inactive experiment:** The current Pages workflow uses a reviewer-entered
> GitHub token rather than this hosted helper. The standard Pages deployment no
> longer configures the helper. See [GitHub token review setup](github-token-review.md)
> for the active workflow. The instructions below are retained for reference.

The picker stays on GitHub Pages. An optional, separately hosted Node service
can post a review comment to the map's **existing open Issue** after the
reviewer starts the action and signs in with GitHub. The helper receives only
the comment and map/Issue identifiers; it does not receive the map image,
approve a landmark, run Codex, create or close an Issue, or start processing.
The reviewer should share an authorized source image separately when a visual
review is needed.

**This integration requires deployment, configuration and a live security
review before use.** The Pages button stays disabled until its helper origin is
configured. No helper is deployed by the repository itself. Review the target
Issue's visibility before submitting coordinates or notes.

## How it works

The Pages button opens a first-party helper window. The draft is sent directly
between those windows, never in a URL, and remains in memory. If necessary,
the reviewer signs in to GitHub in another tab, returns to the helper window,
reviews the map, Issue and comment preview, and selects **Post comment**. This
confirmation is required even for an existing session because GitHub Pages can
host several sites on the same origin. The helper checks the user's current repository
permission and its own trusted Issue-to-map mapping before posting. It stores
the GitHub user credential in an encrypted server-side session and never sends
it to Pages. The helper's state journal records one posting attempt; a lost
response is treated as uncertain rather than retried automatically.

If the result is uncertain, the reviewer must check the Issue for the comment
and close any leftover helper window before explicitly clearing the warning and
trying again. A per-tab warning survives a Pages reload by saving only the map
ID and Issue number in session storage, not the comment or credentials. Browser
storage can be unavailable or removed. Multiple tabs or devices cannot reliably
deduplicate a new, separately initiated request. Popups and JavaScript must be
allowed. The existing copy-and-paste workflow remains available.

## Operator deployment

The helper is a separate long-running Node service; GitHub Pages cannot host
its server-side code. Choose a host supporting HTTPS and a private, encrypted,
persistent POSIX filesystem owned by the service user. Use a single service
instance with a local SQLite-compatible volume, a backup and recovery plan,
and network-level rate limiting. The built-in per-process limiter is not a
substitute for a host or gateway limit. The service refuses to open its
private databases on Windows until ACL checks are implemented; Linux storage
permissions and persistence must be verified on the chosen host.

1. Register and install a GitHub App on the intended repository. Set the
   callback URL to `https://<helper-host>/auth/callback`. Request the minimum
   repository permissions required: **Issues: read and write** and
   **Metadata: read**. Reviewers must authorize the app and have appropriate
   access to the Issue themselves. The helper currently accepts repository
   triage, write, maintain or admin access; someone who can comment on a
   public Issue without one of those roles must use the manual route. [GitHub App user authorization](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-with-a-github-app-on-behalf-of-a-user)
2. Build the repository (`pnpm install --frozen-lockfile` and `pnpm run build`)
   and configure the service's private environment. Do not put secrets in the
   repository, Pages variables, URLs, Issues, or chat:

   | Server environment variable           | Value                                                                                                          |
   | ------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
   | `COMMENT_HELPER_ORIGIN`               | Exact public HTTPS origin of the helper, such as `https://helper.example.org`.                                 |
   | `COMMENT_HELPER_PAGES_ORIGIN`         | Exact Pages origin, such as `https://austinkirwin.github.io`; omit the repository path.                        |
   | `COMMENT_HELPER_REPOSITORY`           | Exact `owner/repository` permitted to receive comments.                                                        |
   | `COMMENT_HELPER_GITHUB_CLIENT_ID`     | The GitHub App's client ID.                                                                                    |
   | `COMMENT_HELPER_GITHUB_CLIENT_SECRET` | The GitHub App's client secret, stored in the host's secret manager.                                           |
   | `COMMENT_HELPER_SESSION_KEY`          | A randomly generated 32-byte key, encoded as base64, stored as a host secret. Keep it stable across restarts.  |
   | `COMMENT_HELPER_STORAGE_DIR`          | Absolute path to the existing owner-only private persistent directory, outside the checkout.                   |
   | `COMMENT_HELPER_ISSUE_BINDINGS`       | Operator-verified JSON mapping each Issue number to its map ID, for example `{"2":"kentwood-mi-zoning-1970"}`. |
   | `PORT`                                | The port assigned by the host.                                                                                 |

   The mapping is currently **manual**: a maintainer must add and verify a
   binding for each new map Issue before the button can post to it. Issue
   titles and editable comments are not treated as authoritative bindings.
   Replacing the session key invalidates existing sign-ins.

3. Start the helper with `node server/start-comment-helper.mjs`. Verify its
   storage ownership, HTTPS, rate limits, sign-in, permitted and denied Issue
   access, and retry behavior in a non-production repository first. The helper
   should run separately from any model-analysis job and retain only the
   permissions needed to post comments.
4. Once verified, set the GitHub repository **variable**
   `VITE_REVIEW_HELPER_ORIGIN` to the helper's public HTTPS origin. This value
   is public and must contain no token, path, query or secret. Re-run the Pages
   deployment so it is embedded in the static build. Keep GitHub App secrets
   exclusively on the helper host.

Test with a real authorized user and a user without access before relying on
the button. The helper intentionally fails closed if its credentials, binding,
storage, or authorization are unavailable. It does not make an Issue comment
idempotent across different user-initiated attempts; inspect the Issue before
retrying an uncertain result.
