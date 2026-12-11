# Optional Render experiment

The active picker uses GitHub Pages, and the review queue uses one GitHub Issue
per map with a manually started Codex session. Render is not needed for this
workflow. This document preserves an optional **picker-only** Render experiment;
it does not sign users in, accept review submissions, run an AI review, close
Issues, or create a review Issue. Nothing here creates or deploys a Render service.

## What the prepared service does

- `render.yaml` defines a Node web service intended for a manually initiated
  evaluation deployment. It builds the browser app with a root URL, runs the
  public-release gate and checks, and starts `server/render-host.mjs`.
- The host serves the compiled app and repository review-copy assets from
  `dist/`, responds to `GET` and `HEAD /healthz`, and listens on Render's
  `PORT` at `0.0.0.0`. No API credentials are needed for this picker-only host.
- Review API paths under `/v1/` return an unavailable response until real,
  separately tested authentication and service adapters are implemented.
  A healthy web process does not mean that automated review is ready.
- The build includes the `maps/inbox/` review-copy bundle. A Render web service
  is publicly reachable by default: everyone who can reach the service can
  retrieve those assets. Do not deploy restricted maps or credentials in the
  bundle. The public-release gate does not replace human provenance review.

## Optional evaluation

These steps are retained for a future experiment. They are not part of the
current Pages workflow and do not need to be performed now.

1. Review the code and changes, run `pnpm run public:check` and
   `pnpm run check`, and commit and push the intended revision. Review any
   change in visibility and the published map assets before deploying.
2. When ready, create a Render **Blueprint** from the target repository and
   select the branch containing the reviewed `render.yaml`. Render
   account setup, resource creation, and any paid plan selection are operator
   actions. The blueprint disables automatic deployment and automatic previews.
3. Once deployed, check `/healthz`, open the picker at the service's root HTTPS
   URL, load a repository review copy, place points and pins, review the
   overlay, and download draft data. Confirm the expected source image and
   visibility. Do not enter confidential material during a public test.
4. After verifying the Render URL, set the GitHub repository variable
   `PICKER_REVIEW_URL` to the credential-free HTTPS base URL. Future map-intake
   Issues use it when constructing picker links. `PAGES_REVIEW_URL` remains a
   fallback for existing configurations; the standard Pages URL remains the
   default if neither is set. Existing Issues are not rewritten automatically.
5. Update any existing Issue links deliberately, and retain the working Pages
   deployment until the replacement has been verified and users have the new
   link. Moving the frontend does not migrate a browser's local storage: ask
   users to download needed draft point data before changing origins. The
   point-data export alone cannot restore a session in the picker. The separate
   manual AI revision import requires its original review submission and
   compatible revision, as described in [Manual Codex review](manual-codex-review.md).

The Render URL is public unless the application implements authentication and
access control. Keeping the repository private does not by itself make a
deployed web service or its static assets private.

## Future service work

The manual Issue-based workflow does not require a Render review service.
Before enabling any direct submissions, implement and test GitHub user sign-in and
authorization, durable private draft and image storage, image identity checks,
an authenticated chat and OpenAI session delivery, and a separately authorized
Issue writer. The service must not close an Issue merely because a request was
queued; it must confirm that the image and point data were delivered to the
review session. Replays and ambiguous failures need durable reconciliation.
The AI revision must have a validated format and a way for the existing Issue and
picker to load it. See [review service integration](review-service-integration.md)
for the detailed status and safeguards.

The existing SQLite journal is only a prototype: it requires a private POSIX
directory outside the repository, does not store images, and still needs Linux
disk and permission verification. Render's free web-service filesystem is
ephemeral and cannot attach a persistent disk; free services also sleep after
inactivity. Do not use the free host filesystem as a durable queue or chat
archive. Persistent disk or managed storage requires separate configuration and
may incur cost; choose and test it before storing review data. An unmounted
browser-local outbox prototype exists, but the picker has no operational
offline submission queue or automatic retry yet.

Only configure real secrets after the corresponding backend integrations have
been built and reviewed. Never place GitHub, Dropbox, or OpenAI credentials in
`VITE_*` variables, source code, URLs, Git history, or Issue comments. The
separate Pages token workflow accepts a reviewer-supplied GitHub token in browser
local storage as documented in [GitHub token review setup](github-token-review.md).
The existing manual Dropbox intake remains independent of this migration.

Render references: [Web services](https://render.com/docs/web-services),
[Blueprints](https://render.com/docs/blueprint-spec),
[Free service limitations](https://render.com/docs/free),
[Persistent disks](https://render.com/docs/disks), and
[Environment variables and secrets](https://render.com/docs/configure-environment-variables).
