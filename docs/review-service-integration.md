# Experimental review submission service

The current direction uses **one GitHub Issue per map** as the review queue,
with a trusted operator manually starting Codex. The picker prepares a comment
for a reviewer to inspect and paste; it does not post or start an agent. See
[GitHub Issue workflow](github-issue-workflow.md) for that workflow.

The service described below is retained as experimental groundwork for a
possible future direct-submission service. Its separate-Issue and hosted-chat
design is superseded by the current same-Issue, manual-agent direction. None of
these components is configured or exposed by the picker-only Render host.

## Earlier proposed service loop

The earlier service design described an iterative exchange:

1. A person places initial fit and independent check landmarks in the Render
   picker and explicitly submits the initial attempt for AI review.
2. A service authenticates the person and delivers the authorized map, point
   data, and any pinned comments to a dedicated review session. After delivery
   is confirmed, it attempts the Issue closure the person requested. The
   service must report partial failures instead of presenting an uncertain
   submission as complete.
3. The AI assesses the attempt and proposes a revised alignment for human
   review. A separately authorized writer opens a new Issue for that revision,
   linking it to the earlier Issue, the specific source image and the review
   round. The new Issue must make the proposed points, overlay and uncertainty
   available to the picker without treating them as approved.
4. The person opens the new Issue, inspects the proposed alignment, and places
   location-specific suggestion pins or edits points. An explicit submission
   sends that round to the review session and requests closure of its Issue;
   the review cycle can then repeat. A human ultimately decides whether a
   record is ready for later processing.

**This loop is planned, not operational.** The existing **Done — review
overlay** control only opens a local preview. It does not submit a review,
close an Issue, run a visual model review, or open the next Issue. No connected
Codex chat or automatic revised-Issue publisher is currently deployed.

That earlier flow would start when a reviewer explicitly chose to submit the
current draft and close its Issue. A service would need to authenticate the reviewer,
verify their permission and the Issue-to-map association, durably save the
draft, and confirm that the authorized map image and point data were delivered
to a dedicated review session. A queue receipt alone is not delivery. Only
after those steps are confirmed may it attempt the requested Issue closure.
Closing an Issue means the draft was submitted; it is not
landmark approval or permission to begin processing.

This is not yet a deployed service or a working Page-to-chat submission. The
repository contains isolated building blocks under development:

- `scripts/review-submission-service.mjs` validates a draft and sequences
  injected authorization, storage, delivery, and Issue-close adapters. It
  does not implement those adapters itself.
- `server/review-api.mjs` provides an HTTP-facing request handler around
  injected adapters, but no production authentication, durable store, chat
  ownership store, or Issue writer is configured. Its request-scoped adapter
  factory avoids sharing user credentials between requests and requires an
  authorization check for each chat read and message.
- `server/github-auth.mjs` and `server/auth-router.mjs` provide unmounted
  GitHub sign-in and routing primitives with server-side tokens. They require
  an encrypted, durable session store with atomic one-use OAuth state. The
  unmounted `server/github-session-store.mjs` implements encrypted SQLite
  records when given a private database and a 32-byte secret-managed key.
  User identity alone does not authorize Issue operations. The Render host
  accepts an explicitly injected authentication handler, but does not enable
  one by default. Sign-in can preserve validated map, Issue and revision query
  parameters, but a local image held in browser memory must be reopened.
  The session store caps records and removes expired entries on insertion;
  public sign-in still needs request rate limiting and admission control.
- `server/github-issue-writer.mjs` provides an unmounted Issue writer using
  request-bound authorization, confirmed handoff and durable operation claims.
  Revision publication still requires a trusted revision store, working picker
  loader and separate durable journal. GitHub Issue updates can race with a
  concurrent human change and require reconciliation.
- `server/review-image.mjs` can retrieve a repository review copy from an
  authenticated GitHub request using a trusted commit and expected checksum.
  It does not authorize the caller, retrieve local attachments, or confirm
  model vision. Those checks remain the host's responsibility.
- `server/review-journal.mjs` provides a prototype SQLite operation journal
  to bind drafts and avoid blindly repeating uncertain delivery or closure
  attempts. Its persistent implementation requires Node 22.13 or later and a
  private POSIX directory outside the repository. It fails closed on Windows;
  its disk persistence and permission checks require Linux verification before
  deployment. The journal does not store the map image or authorize users.
- `server/openai-review-session.mjs` is a server-only OpenAI Agents API
  adapter for creating and continuing review sessions with a draft and an
  image file. The image and draft are supplied to the hosted sandbox. When
  the exact image fits the API's image-input limit, it is also supplied as a
  model image input; for larger images this is explicitly reported as absent.
  Visual inspection and useful overlay generation have not been verified in a
  live run. A modern reference is also needed to verify matches. The adapter's
  initial inline image-file limit is 5 MiB.
- The Pages-side submission and review-chat clients and components define a
  proposed interface, including reviewer follow-up messages. These components
  are not mounted in the application. A configured and tested service and
  durable recovery of submission state are needed before they can be enabled.
- `src/lib/reviewOutbox.ts` defines an unmounted browser queue for immutable
  repository-image requests. It does not persist local images or credentials;
  retry needs a fresh server-verified actor binding. Browser quota, eviction,
  multi-tab behavior and native persistence still need testing.
- `src/lib/reviewRevision.ts` validates proposed draft positions against
  trusted provenance and preserves fit/check roles. Validation does not prove
  alignment or approve a map; production storage and loading remain unfinished.
- `server/revision-store.mjs` is an unmounted private SQLite prototype for
  recording validated draft revisions, explicit publication intent, and a
  follow-up Issue binding. It deliberately reports revisions unavailable to the
  picker until a trusted loader exists. Its persistent storage requires Linux
  verification and an encrypted private volume; it does not itself implement
  user authorization or expose a review endpoint. The picker still needs a
  lookup from the revision link to its bound Issue and source, with current
  repository access checked for the reviewer opening it.

Before deployment, the service needs real, tested implementations of:

1. GitHub sign-in, session protection, exact allowed origins, CSRF protection,
   and per-user repository/Issue authorization; provider credentials must stay
   on the server.
2. Durable private storage and an idempotent operation journal that binds a
   submission, reviewer, Issue, and explicit close intent. Replays must not
   re-close an Issue that a reviewer later reopened; uncertain external
   outcomes require reconciliation rather than blind retries. A previously
   completed closure is not proof that an Issue remains closed; showing its
   current state requires a fresh authorized GitHub read.
3. Authorized image retrieval or upload, image-identity verification,
   durable queueing and session ownership checks. A local review image is not
   included in the existing JSON export and needs a separate authorized
   transfer. Do not close an Issue if the required inputs or delivery to the
   dedicated chat are not confirmed.
4. An authenticated dedicated chat page backed by the session adapter,
   including safe text rendering, follow-up messages, and artifact access.
   A queued review is not the same as a completed analysis or confirmed chat.
5. A separate, narrowly scoped GitHub Issue writer with recorded user intent,
   a tested partial-failure/reconciliation path and human review of all
   proposed changes. The AI analysis job must not have Issue-write powers.
6. A verifiable AI revision format and a way to load that revision in the picker;
   image identity, point roles, uncertainty, parent Issue, and round must
   remain linked. A separate authorized writer must create a single next-round
   Issue only once the revision is available, and must handle retries and
   partial failures without duplicating Issues. No publisher is configured.

The current GitHub Actions text review and manual Dropbox handoff remain
separate from this planned service. API access and a hosting environment must
be configured by the operator; no secrets belong in the Pages client. A
public repository or public Pages site does not make private map content or
review sessions safe to publish.

The [OpenAI Agents API session guide](https://developers.openai.com/api/docs/guides/agents-api/sessions)
describes separate, continuing API sessions. It does not guarantee that such
sessions appear in the Codex desktop sidebar.
