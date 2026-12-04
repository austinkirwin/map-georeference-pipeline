# Review submission service: integration work in progress

The intended flow starts when a reviewer explicitly chooses to submit the
current draft and close its Issue. A service must authenticate the reviewer,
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
  ownership store, or Issue writer is configured.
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

The current GitHub Actions text review and manual Dropbox handoff remain
separate from this planned service. API access and a hosting environment must
be configured by the operator; no secrets belong in the Pages client. A
public repository or public Pages site does not make private map content or
review sessions safe to publish.

The [OpenAI Agents API session guide](https://developers.openai.com/api/docs/guides/agents-api/sessions)
describes separate, continuing API sessions. It does not guarantee that such
sessions appear in the Codex desktop sidebar.
